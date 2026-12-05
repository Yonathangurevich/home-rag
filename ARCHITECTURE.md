# ARCHITECTURE: Home RAG

> Status: sections 1–9 **approved**. section 10 (documentation sources, AD-9 to AD-15) **approved** (2026-12-05). Based on [PRD.md](PRD.md).
> Routes: `/health` and `/mcp` at the root; any future non-MCP routes go under `/api/...`.
> Code style: classes with a singleton export per file (`export const x = new X()`), matching the project template.
> Items marked ✅ **Verified** were tested on this machine on 2026-10-16. Everything else is a design decision, not tested yet.

## 1. System Overview

A single Node.js process in a single Docker container on the NAS. It exposes one MCP endpoint over HTTP, embeds text with a local model, and stores everything in one SQLite file.

```mermaid
flowchart LR
    C[MCP client<br/>Claude Code / Desktop] -->|"POST /mcp<br/>Bearer token"| A[Auth middleware]
    subgraph Container["Docker container (NAS, x86_64)"]
        A --> M[MCP server<br/>tools layer]
        M --> S[Services<br/>entry / tag / search]
        S --> E[Embedding service<br/>EmbeddingGemma 2, text-only]
        S --> D[DAL<br/>node:sqlite + sqlite-vec]
    end
    D --> V[("/data volume<br/>rag.db + model cache")]
    E --> V
```

## 2. Component Responsibilities

| Layer | Folder | Does | Never does |
|---|---|---|---|
| **App** | `src/app.ts` (listen) + `src/startup.ts` (`build()` = Express app with controllers, used by tests on port 0; `start()` = startup checks + `build()`) + `src/utils/start-checker.ts` | Startup checks (token, DB, model warm-up), building the app, listening | Business logic |
| **Auth middleware** | `src/middleware/security-middleware.ts` + `src/utils/cyber.ts` | Bearer check with `crypto.timingSafeEqual`, in front of both `/mcp` routes | Anything else |
| **Controllers** | `src/controllers/` | `HealthController` (`GET /health`) and `McpController` (`POST /mcp`, `GET /mcp` → 405) | Business logic |
| **Tools** (MCP) | `src/tool/` | Declares each tool: name, description and zod input schema. Calls one service method, formats the result or error for MCP | SQL, embedding, business rules |
| **Services** | `src/services/` | Business rules, versioning, transactions, building the embedding text | Know about MCP or HTTP |
| **Embedding service** | `src/services/embedding-service.ts` | Loads the model once, turns text into `Float32Array(768)` | Know about entries |
| **DAL** | `src/utils/dal.ts` | Runs SQL, provides transactions | Business rules |

**Why this split:** the services don't depend on MCP. If REST is ever added, only a new thin layer is written. Services can also be tested without an MCP client.

## 3. Database Design

The DB is empty, so `schema.sql` is **rewritten** rather than migrated. Changes from the first draft:
- collections are removed;
- `deleted_at` is added;
- the vector table drops its `collection_id` column.

```sql
entries (
    id TEXT PK,                -- crypto.randomUUID()
    title TEXT NOT NULL, description TEXT NOT NULL, content TEXT NOT NULL,
    current_version INTEGER NOT NULL DEFAULT 1,
    created_at, updated_at TEXT NOT NULL,
    deleted_at TEXT NULL       -- soft delete
)
tags (id INTEGER PK, name TEXT NOT NULL UNIQUE)
entry_tags (entry_id → entries ON DELETE CASCADE, tag_id → tags, PK(entry_id, tag_id))
entry_versions (
    entry_id → entries ON DELETE CASCADE, version INTEGER,
    title, description, content, tags_snapshot TEXT /* JSON array */, created_at,
    PK(entry_id, version)
)
entry_vectors USING vec0 (entry_id TEXT PRIMARY KEY, embedding FLOAT[768] distance_metric=cosine)
```

Connection settings, set once in `dal.loadDb()`:
- `PRAGMA foreign_keys = ON`, already there.
- `PRAGMA journal_mode = WAL`, new. A crash mid-write can't corrupt the DB, and reads don't block on writes.

## 4. Important Technical Decisions

### AD-1: MCP transport is stateless Streamable HTTP
- **Problem:** clients connect over the network. MCP over HTTP can be stateful (with sessions) or stateless.
- **Options:**
  - *Stateful sessions:* needed only for server→client notifications or long-running streams.
  - *Stateless:* a new `McpServer` and transport per request.
- **Tradeoffs:** stateless has no session store, no cleanup and no "session expired" errors, but it can't push notifications. We don't need notifications.
- **Recommendation:** stateless. Use `@modelcontextprotocol/sdk` **1.32.1** (latest), with `createMcpExpressApp()` and `new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })` inside `app.post("/mcp")`. ✅ **Verified** against the SDK's own `simpleStatelessStreamableHttp` example.
- **Consequences:** each request is independent. Creating a server per request is cheap, because the expensive parts (DB and model) are module singletons.

### AD-2: Every version is a snapshot, including the current one
- **Problem:** the PRD says "preserve the previous version". There are two ways to store that.
- **Options:**
  - **A.** `entry_versions` holds only *old* versions, and the current state lives only in `entries`.
  - **B.** `entry_versions` holds *every* version, including the current one. v1 is written at create.
- **Tradeoffs:** with B, the current content is stored twice, which costs disk. In return:
  - `get_version(n)` works the same for every `n`;
  - `list_versions` is one simple query;
  - a restore is just "copy row n".
  
  With A, every version query needs an "is this the current one?" branch.
- **Recommendation:** B. The PRD already accepts extra disk use for simplicity.
- **Consequences:** create writes v1, and every update writes the new snapshot. `entries` always equals the latest snapshot.

### AD-3: Write path: embed first, then one synchronous transaction
- **Problem:** an update must be atomic, but embedding is slow (~300 ms) and async.
- **Recommendation:**
  1. Validate the input and load the current entry.
  2. Build the new state.
  3. `await embed(newState)`. If this fails, nothing has been written.
  4. `BEGIN IMMEDIATE` → update `entries` → replace the tag links → insert the snapshot → delete and insert the vector → `COMMIT`. On any error: `ROLLBACK`.
- **Key rule:** **never `await` inside a transaction.** `node:sqlite` is synchronous, and JavaScript runs one thing at a time. While a transaction contains no `await`, no other request can run in the middle of it. That's what makes it safe with no locking code.
- **Consequences:**
  - Add a small `dal.transaction(fn)` helper, so BEGIN/COMMIT/ROLLBACK lives in one place.
  - Concurrent updates to the *same* entry: the second one reads the state after the first commit, because of the reload inside step 4. See risk R-3.

### AD-4: What gets embedded, and the prompt format
The [model card](https://huggingface.co/google/embeddinggemma-2) asks for specific prefixes. ✅ **Verified**.
- **Document** (an entry): `title: {title} | text: {description} Tags: {tag1, tag2}`
- **Query** (a search): `task: search result | query: {query}`

> ⚠️ The current `embedQuery` uses `task: search results` (plural). The model card says `search result` (singular). Fix this in M1.

- **Consequences:** changing either format later means re-embedding every entry, so keep both in one place in the embedding service.

### AD-5: Load the model as text-only
- **Problem:** EmbeddingGemma 2 is multimodal. By default transformers.js also downloads and loads the vision and audio encoders (~535 MB) that we never use.
- **Recommendation:** load the model's config with `AutoConfig.from_pretrained`, set `vision_config` and `audio_config` to `null`, and pass that config to `pipeline()`. ✅ **Verified:** only the text model session loads, and it returns the same 768 dims and the identical similarity score (0.8140) as the full model. RSS was 770 MB vs 819 MB.
- **Consequences:** ~535 MB less to download and store on the NAS. Load the model **at startup**, before `listen()`, so the first request isn't slow and a broken model fails at boot, not mid-request.

### AD-6: Tag-filtered search uses a KNN query with `entry_id IN (...)`
- **Problem:** an entry has many tags, so a tag can't be a single column in the vector table. The PRD flagged this as a risk.
- **Options:**
  - over-fetch, then filter (can miss results);
  - full scan with `vec_distance_cosine` (exact, but more SQL);
  - KNN with an `IN` subquery.
- **Recommendation:** use the KNN query with an `IN` subquery:
  ```sql
  SELECT entry_id, distance FROM entry_vectors
  WHERE embedding MATCH ? AND k = ?
    AND entry_id IN (SELECT et.entry_id FROM entry_tags et JOIN tags t ON t.id = et.tag_id WHERE t.name = ?)
  ```
  ✅ **Verified** on sqlite-vec 0.1.9 with 5,000 entries and a tag on only 2% of them: exact results (identical to the full scan) in ~6 ms. Without a tag, the plain KNN took ~15 ms.
- **Consequences:**
  - The PRD risk about over-fetching is resolved.
  - Deleted entries have no vector, so they can never appear in search.
  - The service then loads the metadata of the returned ids with one `SELECT ... WHERE id IN (...)`.

### AD-7: Auth uses a static bearer token
- Middleware on `/mcp` only. It compares the header to `MCP_TOKEN` with `crypto.timingSafeEqual`, which avoids leaking the token through response timing. A missing or wrong token gets a `401`.
- The server **refuses to start** if `MCP_TOKEN` is empty.
- `/health` stays open, for the Docker healthcheck.

### AD-8: Errors
- Services throw `ClientError(status, message)`, which already exists in `src/models/client-error.ts`, for expected problems: not found, unknown tag, validation.
- The tools layer turns a `ClientError` into an MCP result with `isError: true` and the message, e.g. "Unknown tag 'prompts'. Valid tags: code-template, prompt". The agent can read that and correct itself.
- Any other error is logged with its stack, and the agent gets "Internal error".

## 5. Main Flows

**save_entry:**
1. zod validation.
2. Check the tags exist.
3. `embed(doc text)`.
4. Transaction: insert `entries` (v1), `entry_tags`, `entry_versions` v1, `entry_vectors`.
5. Return the entry.

**update_entry / restore_version:**
1. Load the entry. It must exist and not be deleted.
2. Merge the partial fields, or for a restore, take them from snapshot n.
3. Check the tags.
4. Embed.
5. Transaction: as in AD-3, with `current_version + 1`.

**search_entries:**
1. Embed the query.
2. KNN, using the AD-6 query when a tag is given.
3. Load the metadata and tags for the ids.
4. Return them in distance order, with `score = 1 - distance`.

**delete_entry:** in a transaction, set `deleted_at` and delete the vector row.

## 6. Deployment

| Item | Choice | Why |
|---|---|---|
| Base image | `node:26-slim` (Debian) | The prebuilt `sqlite-vec` and `onnxruntime-node` binaries target glibc on x86_64. Alpine uses musl, where these binaries are not expected to work. |
| Run command | `tsx src/app.ts` | Same as dev, no build step. Fine for a personal service. |
| Volume | `/data` → `rag.db` + `models/` | The DB and the model survive image rebuilds. The model downloads once, on first start. |
| Model cache | `env.cacheDir = /data/models` | It currently sits in `node_modules`, which every rebuild or `npm install` wipes. |
| Config (env) | `MCP_TOKEN`, `DATA_DIR=/data`, `PORT=4000` | Paths are no longer hard-coded relative to `__dirname`. |
| Restart | `restart: unless-stopped` + healthcheck on `/health` | Comes back by itself after a NAS reboot. |
| Network | Port mapped on the LAN. **Changed by AD-14:** `/mcp` + OAuth also public through a `cloudflared` container (outbound-only tunnel). | claude.ai and the phone app call MCP from Anthropic's cloud, not from the device. |

`schema.sql` moves out of the data folder and into the code (`src/db/schema.sql`), because code and data live in different places in Docker.

## 7. Testing Strategy

| Type | What | How |
|---|---|---|
| **Unit** | Embedding-text builders, tag-name validation | `node:test` (built into Node) with `tsx` |
| **HTTP** (zero2prod style) | Auth and routing over real HTTP | `startApp.build()` listening on port 0, then `fetch` |
| **Integration** (most value) | Services against a real SQLite DB in `:memory:`, with a **fake embedding service** that returns fixed vectors | Fast, no model needed. Covers versioning, atomicity (a forced failure mid-update must change nothing), soft delete and the tag filter. |
| **Model smoke test** | The real model returns 768 dims, and a related query ranks above an unrelated one | Run manually or before a deploy. Slow. |
| **End-to-end** | The real MCP endpoint | MCP Inspector (`npx @modelcontextprotocol/inspector`), then Claude Code connected for real |

To fake the embedding service, services get it as a constructor argument instead of importing the singleton directly. This is the one abstraction we add, and it exists only for testing.

## 8. Known Risks

| ID | Risk | Mitigation |
|---|---|---|
| R-1 | First start on the NAS needs internet and ~310 MB of downloads | One-time. Cached on the volume afterwards. |
| R-2 | NAS CPU speed: an embed took ~300 ms on this laptop and may be slower on the NAS | Fine for a single user. Measure in the deployment milestone. |
| R-3 | Two updates to the same entry at the same moment | Very unlikely for one user. The transaction reloads `current_version` inside itself, so the version number stays correct and nothing is lost: the later update wins. |
| R-4 | Search quality depends on the descriptions agents write | Good tool descriptions that tell agents *how* to write title, description and tags. Revisit after real use. |
| R-5 | Changing the model or prompt format makes existing vectors incompatible | Out of scope now. A future `reembed` script can rebuild `entry_vectors` from `entries`. |

## 9. Housekeeping (from the existing template)
`package.json` contains template leftovers this project doesn't use: `mysql2`, `axios`, `jsonwebtoken`, `smart-saver`, `express-fileupload`, `striptags`, `cors`, and the `data-controller` / `DataModel` placeholders. **Recommendation:** remove them in M1, so the project only has what it uses. Fewer dependencies means less to update and less attack surface.

## 10. Documentation sources (approved 2026-12-05)

Based on [PRD.md §9](PRD.md). Same layering (tools → services → dal), same style (class + singleton export, injected `Dal` and embedder, `ClientError`, `toolLogger.run`). Items marked ✅ **Verified** were tested on 2026-12-05.

```mermaid
flowchart LR
    S[rag-tok scraper<br/>home PC] -->|"POST /api/docs/pages<br/>INGEST_TOKEN, LAN only"| I[DocIngestService]
    I -->|"1 transaction"| D[(rag.db<br/>doc_pages / doc_chunks / doc_chunks_fts)]
    W[DocEmbedWorker<br/>background loop] -->|"chunks without a vector"| D
    W --> E[EmbeddingService]
    P[claude.ai / phone] -->|"HTTPS + API key"| CF[Cloudflare Tunnel] --> M[/mcp/]
    L[Claude Code / Desktop] -->|"LAN/VPN + bearer"| M
    M --> Q[DocSearchService<br/>FTS5 + KNN, merged]
    Q --> D
```

### Schema (added to `schema.sql`)
```sql
doc_sources (id INTEGER PK, name TEXT NOT NULL UNIQUE,          -- 'tiktok-business-api'
             created_at TEXT NOT NULL DEFAULT (datetime('now')))
doc_pages   (id INTEGER PK, source_id → doc_sources, slug TEXT NOT NULL,
             title TEXT NOT NULL, url TEXT NOT NULL, content_hash TEXT NOT NULL,
             scraped_at TEXT, ingested_at TEXT NOT NULL DEFAULT (datetime('now')),
             UNIQUE (source_id, slug))
doc_chunks  (id INTEGER PK, page_id → doc_pages ON DELETE CASCADE, ord INTEGER NOT NULL,
             heading TEXT NOT NULL, content TEXT NOT NULL, has_code INTEGER NOT NULL,
             embedded INTEGER NOT NULL DEFAULT 0,               -- 0 = queued for the worker
             UNIQUE (page_id, ord))
doc_chunks_fts USING fts5(title, heading, content)               -- rowid = doc_chunks.id
doc_chunk_vectors USING vec0(chunk_id INTEGER PRIMARY KEY, embedding FLOAT[768] distance_metric=cosine)
CREATE INDEX idx_doc_chunks_pending ON doc_chunks(embedded) WHERE embedded = 0;
```
- The FTS and vector tables are **virtual tables**, so foreign keys and `ON DELETE CASCADE` do not reach them. Every delete of chunks deletes their FTS and vector rows **explicitly, in the same transaction** (see AD-10). This is the main trap in this design.
- The FTS table is a plain FTS5 table (it stores its own copy of the text, ~9 MB), not an "external content" table. External content needs triggers that silently corrupt the index when they get out of sync; the copy is cheaper than that risk.

### AD-9: Chunking happens on the server, from the scraper's blocks
- **Problem:** chunk rules decide search quality and must be identical for every source and every re-send.
- **Recommendation:** the scraper sends the page as it is already saved (`{ title, slug, url, scrapedAt, blocks[], text }`). A pure `chunkPage(page)` function on the server:
  - starts a new chunk at each heading of level ≤ 2;
  - keeps code blocks inside the section they follow (as ```` ```lang ```` fences);
  - splits a section longer than **6,000 characters** at block boundaries (never inside a block, unless one block alone is larger, e.g. a 249K-char page: then at line boundaries);
  - drops sections with no body; a page with no headings becomes one chunk.
- **Consequences:** the chunker is a pure function, so it is unit-tested without a DB. Changing it means re-ingesting with a `force` flag.
- **To verify in task 1 of the docs milestone:** EmbeddingGemma 2's maximum input length, so 6,000 characters (~1,500 tokens) is not truncated.

### AD-10: Ingest writes text now, vectors later
- **Problem:** AD-3 embeds *before* writing. For docs that would mean ~10,000 embeds (~1 hour on the laptop, longer on the NAS) inside an HTTP request.
- **Recommendation:** two steps.
  1. **Ingest (sync, one transaction per page):** hash compare → skip, or: delete the old chunks' vector rows, FTS rows and chunks → insert the page row, chunks (`embedded = 0`) and FTS rows. No `await` inside (same rule as AD-3).
  2. **Embed worker (background):** `select … from doc_chunks where embedded = 0 limit 1` → `await embed()` (outside any transaction) → transaction: check that the chunk still exists, insert its vector, set `embedded = 1`. If the chunk was replaced meanwhile, the vector is thrown away.
- **Tradeoffs:** for a while, a page is keyword-searchable but not yet vector-searchable. Acceptable: search merges whatever exists, and `list_doc_sources` shows `pendingEmbeddings`.
- **Consequences:** the worker starts after warm-up, processes one chunk at a time (single user, keeps RAM flat), and survives restarts because the queue is just the `embedded = 0` rows.

### AD-11: Hybrid search with Reciprocal Rank Fusion
- **Problem:** vector search finds meaning, keyword search finds exact API terms. Their scores are on different scales.
- **Recommendation:** run both (top 30 each, filtered by source with the AD-6 `IN` pattern), then merge by rank: `score = Σ 1 / (60 + rank)`. A chunk found by both rises to the top. Return the top `limit` with `snippet()` from FTS5, or the first 300 characters.
- ✅ **Verified:** FTS5 is built into `node:sqlite` (SQLite 3.50.2). With the default `unicode61` tokenizer, the quoted phrases `"adgroup/create"`, `"optimization_goal"` and `"/open_api/v1.3/adgroup/create/"` each match the right row and not a decoy row containing the same words in another order.
- **Embedding format for a chunk:** `title: {pageTitle} > {heading} | text: {content}` (the AD-4 document format). The query format is unchanged.

### AD-12: Agent text never reaches FTS5 syntax
- **Problem:** `MATCH` has its own query language. Raw input such as `"`, `*`, `NEAR(`, `-x` or `AND` throws a syntax error, which would become an internal error.
- **Recommendation:** a pure `buildFtsQuery(text)`: lower-case → split into words on whitespace → keep only `[a-z0-9_/.\-]` → wrap each word in double quotes → join with `OR`, with at most 12 words. bm25 ranks chunks that match more words higher. Empty after cleaning → skip FTS and use the vector side only.
- **Consequences:** unit tests feed it hostile strings and run the result against a real FTS5 table in `:memory:`.

### AD-13: Bounded responses
- Every tool caps its output: search results are snippets only; `get_doc_chunk` returns one chunk (≤ 6,000 characters by AD-9); `get_doc_page` and `list_doc_pages` return parts of ≤ 40,000 characters with an opaque `nextCursor` (the next `ord` or offset). An agent can read anything, but no single response can flood its context.

### AD-14: Public access: Cloudflare Tunnel + API key (owner decision, 2026-12-05)
- **Problem:** claude.ai and the phone app reach MCP servers from Anthropic's cloud, so the server needs a public HTTPS URL.
- **Decision:**
  - A 5th tunnel on the owner's existing Cloudflare account and domain, run by a `cloudflared` container next to the app (outbound only, no router port). The public hostname routes only `/mcp` to the app.
  - `/mcp` requires the API key (`MCP_TOKEN`), accepted as `Authorization: Bearer <key>` **or** `X-API-KEY: <key>`, both compared with `crypto.timingSafeEqual`. Missing or wrong → `401`. One check for LAN and public.
- **Open (task 1 of M8, before code):** claude.ai custom connectors and the phone app may support only OAuth or no auth, with no field for a static header. If so, a minimal OAuth layer is added **for those clients only**, and the key check stays.
- **Consequences:** the NAS is reachable on one public hostname, guarded by a 64-character key. A rate limit on `/mcp` is added in M8.

### AD-15: The ingest endpoint
- `POST /api/docs/pages` with `INGEST_TOKEN` (as `Authorization: Bearer` or `X-API-KEY`) (a different token from `MCP_TOKEN`), body `{ source, pages: DocPage[] }`, at most 50 pages or 5 MB per request (the scraper batches). The route is not routed through the tunnel.
- Returns `{ inserted, updated, unchanged, rejected: [{ slug, reason }] }`. One bad page is rejected alone, and the rest of the batch still goes in.
- `GET /api/docs/status` returns counts per source and the embed queue length, so the scraper can show progress.
- `express.json` needs a larger limit on this route only (same issue as task 3.7a).

### New risks
| ID | Risk | Mitigation |
|---|---|---|
| R-6 | Virtual-table rows (FTS, vectors) left behind when chunks are replaced | Explicit deletes in the same transaction; a test counts all four tables after a replace |
| R-7 | Full TikTok embed takes hours on the NAS CPU | Background worker, resumable queue, keyword search works meanwhile; measure in the deploy milestone |
| R-8 | Public exposure | Only `/mcp` public, 64-char key, rate limit; ingest LAN-only |
| R-9 | The docs site changes its layout, and the scraper saves empty pages | The scraper refuses to send pages with no blocks; the server rejects them too |
