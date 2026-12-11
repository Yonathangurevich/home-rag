# MILESTONES: Home RAG

> Based on the approved [PRD.md](PRD.md) and [ARCHITECTURE.md](ARCHITECTURE.md).
> Only the **current** milestone is broken into detailed tasks. Later milestones get their tasks when we reach them.
> Time estimates are rough.

## Roadmap

| # | Milestone | Deliverable | Depends on |
|---|---|---|---|
| M1 ✅ | Foundation | The app boots, creates the final schema, warms up the model (text-only), and has transactions and tests | none |
| M2 ✅ | Tags, end to end over MCP | The first real tools, `list_tags` and `add_tag`, callable from MCP Inspector over HTTP with a bearer token | M1 |
| M3 ✅ | Save, get, search | `save_entry`, `get_entry`, `search_entries` (with the tag filter) | M2 |
| M4 ✅ | Docs: storage and ingest | Docs schema, `chunkPage`, `POST /api/docs/pages`, background embed worker | M3 |
| M5 ✅ | Docs: search and tools | Hybrid `search_docs` + the 4 read tools, tested against real TikTok pages | M4 |
| **M6** | **rag-tok: slim scraper + sender** | rag-tok on GitHub: scrape + `npm run send` to the NAS, no OpenAI, no secrets | M4 (the ingest contract) |
| M7 | Docker on the NAS | Container on the NAS, full TikTok ingest, Claude Code connected over LAN/VPN | M5, M6 |
| M8 | Public access | Cloudflare Tunnel (5th tunnel) + API key; claude.ai and the phone app connected | M7 |
| M9 ✅ | Entries: update and versions | `update_entry`, `list_versions`, `get_version`, `restore_version`, all atomic | M3 |
| M10 ✅ | Entries: delete and list | `delete_entry` (soft), `list_entries`. The full entries toolset. | M9 |
| M11 | Real-use tuning | Tool descriptions tuned from real use, logging reviewed, open issues closed | M8 |

> **Changed 2026-12-05 (approved):** documentation sources were added (PRD §9, ARCHITECTURE §10). The old M4/M5 (versions, delete) move to M9/M10, because the TikTok docs need neither. The old M6/M7 become M7/M11, and public access (M8) is new.

Why this order:
- **M2** is the first *vertical slice*. It's a tiny feature (tags), but it goes through every layer: MCP → service → DAL → DB, plus auth. Every later milestone is "more tools on a path that already works".
- **Docker comes after the tools** because its risks (image, volume, NAS) don't change the code design. The design decisions that affect Docker (`DATA_DIR`, the cache folder) are made in M1.

---

## Milestone 1: Foundation ✅ (completed 2026-10-23)

**Goal:** a clean project that starts up correctly with the final schema, a reliable embedding service, a transaction helper, and a working test setup.

**Why it matters:** every later milestone writes entries, and writing entries depends on four things built here:
- the schema;
- atomic transactions;
- correctly formatted embeddings;
- a way to test without running the real model.

**Dependencies:** none.

**Deliverable:** `npx tsx src/app.ts` does all of this:
- creates `data/rag.db` with the final schema;
- loads the model (text-only, cached in `data/models`);
- prints the sqlite-vec version, the vector length (768) and "ready";
- `npm test` passes.

**Acceptance criteria:**
- [x] No unused dependencies or template files are left.
- [x] All paths come from config (`DATA_DIR`), with nothing hard-coded to `src/assets`.
- [x] The schema matches ARCHITECTURE.md section 3: no collections, `deleted_at` added, WAL mode.
- [x] A failure inside `dal.transaction()` rolls everything back. Shown by a test.
- [x] The model loads text-only from `data/models`, and nothing goes into `node_modules/.cache`.
- [x] `embedQuery` uses `task: search result | query:`. `embedDocument` uses `title: … | text: …`. Both return `Float32Array(768)`.
- [x] A failed model load can be retried.
- [x] `npm test` runs and passes.

**Tasks:**
- [x] **1.1** Remove unused dependencies and template files (10 min)
- [x] **1.2** Config: `DATA_DIR`, `dbPath`, `modelCacheDir` from env (10 min)
- [x] **1.3** Move and rewrite `schema.sql` to the final schema (15 min)
- [x] **1.4** DAL: take the DB path as a parameter, load the schema from its new location, enable WAL (10 min)
- [x] **1.5** DAL: `transaction(fn)` helper (10 min)
- [x] **1.6** Test setup: `node:test` + `npm test`, then a first test that proves the transaction rollback (15 min)
- [x] **1.7** Embedding: cache in `modelCacheDir` + text-only loading (15 min)
- [x] **1.8** Embedding: fix the query prefix, add `embedDocument`, return `Float32Array` (10 min)
- [x] **1.9** Embedding: retry after a failed load + `warmUp()` (10 min)
- [x] **1.10** `app.ts`: startup sequence (warm up → print versions → "ready") (10 min)

**Verification:**
- `rm -rf data && npx tsx src/app.ts`: the first run downloads the model to `data/models`; the second run starts with no download.
- `npm test` is green.

**Learning topics:**
- *Must understand now:* transactions (BEGIN/COMMIT/ROLLBACK), and why `await` inside one is dangerous; environment-based config.
- *Useful later:* SQLite WAL mode, how ONNX models are split into files.

**References:**
- [SQLite transactions](https://www.sqlite.org/lang_transaction.html)
- [node:sqlite](https://nodejs.org/api/sqlite.html)
- [node:test](https://nodejs.org/api/test.html)
- [Transformers.js env settings](https://huggingface.co/docs/transformers.js/api/env)

---

## Milestone 2: Tags, end to end over MCP ✅ (completed 2026-10-30)

**Goal:** a running MCP server on `POST /mcp`, protected by a bearer token, with the first two real tools: `list_tags` and `add_tag`.

**Why it matters:** this is the first *vertical slice*: an agent's call goes through every layer (HTTP → auth → MCP tool → service → DAL → SQLite) and back. Every later milestone only adds tools to this working path.

**Dependencies:** M1.

**Deliverable:** with the app running, MCP Inspector (and then Claude Code) connects with the token, sees `list_tags` and `add_tag`, and can call them.

**Acceptance criteria:**
- [x] The app refuses to start without `MCP_TOKEN`.
- [x] `GET /health` answers without a token. `POST /mcp` without a valid token gets `401`.
- [x] Tag names are trimmed and lower-cased, and must be kebab-case (`code-template`). Anything else is rejected with a readable message.
- [x] `add_tag` is idempotent: adding an existing name returns it, not an error.
- [x] Services get their `Dal` through the constructor, and tag-service tests run on `:memory:`.
- [x] A `ClientError` thrown in a service reaches the agent as a tool error (`isError: true`) with its message. Other errors are logged and reach the agent as "Internal error".
- [x] Every tool call is logged as one line: tool name, duration, ok/error.
- [x] Claude Code is connected and has called both tools.

**Tasks:**
- [x] **2.1** Install the MCP SDK; add `MCP_TOKEN` to `.env` and config; refuse to start without it (10 min)
- [x] **2.2** HTTP server: `createMcpExpressApp()`, `GET /health`, stateless `POST /mcp` with an empty MCP server; `app.ts` listens after "ready" (15 min)
- [x] **2.3** Auth middleware: bearer token checked with `crypto.timingSafeEqual`, only on `/mcp` (15 min)
- [x] **2.4** Tag name rules: pure `normalizeTagName()` + unit tests (10 min)
- [x] **2.5** `TagService` with an injected `Dal`: `listTags()` and `addTag()` (idempotent) + tests on `:memory:` (15 min)
- [x] **2.6** Tools layer: register `list_tags` and `add_tag` (zod input, clear descriptions) + one helper that turns results and errors into MCP responses (15 min)
- [x] **2.7** Per-call logging inside that helper (10 min)
- [x] **2.8** End to end: MCP Inspector, then `claude mcp add` and real calls from Claude Code (10 min)

**Verification:**
- `npm test` green (tag rules + tag service).
- `curl` without a token → 401; `/health` → 200.
- Inspector: both tools listed; `add_tag("Code Template ")` → `code-template`; `add_tag("bad name!")` → readable tool error.

**Learning topics:**
- *Must understand now:* what MCP is (tools, JSON-RPC, transports); HTTP status codes and headers; middleware; dependency injection (passing the `Dal` in).
- *Useful later:* timing attacks; idempotency; structured logging.

**References:**
- [MCP specification: transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [MCP Inspector](https://github.com/modelcontextprotocol/inspector)
- [Claude Code: connecting MCP servers](https://docs.claude.com/en/docs/claude-code/mcp)

## Milestone 3: Save, get, search ✅ (completed 2026-12-05)

**Goal:** an agent can save an entry and find it again by meaning, getting back the exact content.

**Why it matters:** this is the core of the product. Everything after it (update, versions, delete) changes entries that this milestone creates.

**Dependencies:** M2 (tags, tools layer, `toolLogger.run`).

**Deliverable:** from Claude Code: "save this as a template" → `save_entry`; later "find my X template" → `search_entries` → `get_entry` returns the content byte for byte.

**Acceptance criteria:**
- [x] `save_entry` validates input, requires ≥1 **existing** tag (unknown tags → readable error naming them and pointing to `add_tag`), embeds title + description + tags, and writes entry + tag links + version 1 + vector in **one** transaction.
- [x] If embedding or any insert fails, nothing is written.
- [x] `get_entry` returns the content exactly as saved (newlines, unicode, trailing spaces). Unknown id → readable "not found".
- [x] `search_entries` returns metadata + score (no content), default 5 / max 20, optional tag filter that is exact (AD-6).
- [x] Services get `Dal` **and** the embedder injected; service tests use a fake embedder (no model) on `:memory:`.
- [x] Real use: a saved entry is found in the top 5 for a natural-language request.

**Tasks:**
- [x] **3.1** Clean up the WIP: remove `snippet-*`, rewrite `entries-model.ts` to match the schema (no `collection_id`) (10 min)
- [x] **3.2** `TagService.resolveTags(names)`: normalize, de-duplicate, require ≥1, reject unknown names in one readable error + tests (15 min)
- [x] **3.3** Entry input rules: required title/description/content, length limits, content ≤ ~1 MB, as a pure function + tests (10 min)
- [x] **3.4** `EntryService` with injected `Dal` + embedder; `saveEntry()` per AD-3 (embed first, then one sync transaction) + tests with a fake embedder, incl. "nothing written on failure" (15 min)
- [x] **3.5** `getEntry(id)`: content + tags + version; not found / deleted → `ClientError` 404; round-trip test with tricky content (15 min)
- [x] **3.6** `searchEntries(query, tag?, limit?)`: KNN, optional tag filter (`IN` subquery), score = 1 − distance, limits; tests with hand-made vectors (15 min)
- [x] **3.7a** Raise the HTTP body limit: `createMcpExpressApp` always applies `express.json()` with the 100 KB default and has no option to change it, so a large `save_entry` would get a 413 before reaching validation; test with a body over 100 KB (15 min)
- [x] **3.7b** Register `save_entry`, `get_entry`, `search_entries` with agent-ready descriptions (15 min)
- [x] **3.8** End to end with the real model from Claude Code: save 3–5 real items, search in plain language, check top-5 hits; note what to tune (15 min)
  - **Result (2026-12-05):** 3 real items saved (1 prompt of 40,921 chars, 2 code-templates). In a fresh session, "do I have something saved for logging MCP tools or similar?" found both code-templates, and the answer described them correctly. DB check: each entry has its tag and a version-1 snapshot equal to its content. The ToolLogger entry equals `src/tools/tool-logger.ts` except line endings: the file is CRLF on disk, and the client sent LF. The server stores what it receives (3.5 test with `
`), so this is client-side normalization, not loss.
  - **To tune (M11):** nothing urgent. The server log was not visible in this run (the start command piped output through `grep`, which buffers); run without the pipe next time.

**Verification:**
- `npm test` green (no model loaded in tests).
- Claude Code: save → search → get round trip; the app log shows one line per call.

**Learning topics:**
- *Must understand now:* why we embed **before** the transaction (AD-3); KNN and cosine distance; injecting a fake instead of the real model.
- *Useful later:* UUIDs vs integer ids; recall vs precision when filtering a KNN search.

**References:**
- [sqlite-vec KNN queries](https://alexgarcia.xyz/sqlite-vec/features/knn.html)
- [EmbeddingGemma model card](https://huggingface.co/google/embeddinggemma-2)

## Milestone 4: Docs: storage and ingest ✅ (completed 2026-12-05)
- **Goal:** pages sent by a scraper are stored, chunked, keyword-indexed and queued for embedding (ARCHITECTURE AD-9, AD-10, AD-15).
- **Acceptance:**
  - [x] EmbeddingGemma 2's maximum input length is checked, and the 6,000-character chunk limit is confirmed or changed (first task, before code). `max_position_embeddings` = 262,144 (sliding window 512), so 6,000 characters (~1,500 tokens) is far from truncation. Confirmed.
  - [x] `chunkPage` is pure and unit-tested on real saved TikTok pages: headings split, code stays with its section, the 249K-char page is split, empty sections dropped.
  - [x] Ingest is per-page atomic: a forced failure mid-page leaves the old page intact (counts of all 4 doc tables checked).
  - [x] Re-sending an unchanged page writes nothing; a changed page leaves no orphan FTS or vector rows (R-6).
  - [x] The worker embeds queued chunks, resumes after a restart, and discards a vector whose chunk was replaced meanwhile.
  - [x] `POST /api/docs/pages` needs `INGEST_TOKEN` (not `MCP_TOKEN`), rejects bad pages one by one, accepts a 5 MB body.
- **Tasks** (each ends with `npm test` green and one commit `M4.<n> done: …`):
  - [x] **4.1** Check the model's maximum input length; confirm the 6,000-character chunk limit (done before M3 closed, see above)
  - [x] **4.2** Docs schema in `db/schema.sql`: `doc_sources`, `doc_pages` (unique `source_id + slug`, `content_hash`), `doc_chunks` (`page_id`, `ordinal`, `heading`, `content`, `embedded` 0/1), `doc_chunks_fts` (FTS5, rowid = chunk id), `doc_chunk_vectors` (vec0, 768, cosine). Test: schema loads on `:memory:`, and an FTS insert + `match` finds `"adgroup/create"` (15 min)
  - [x] **4.3** `DocPageModel` + zod rules for a sent page (title, slug, url, scrapedAt, `blocks[]` not empty, known block types) + tests, incl. a page with no blocks rejected (R-9) (10 min)
  - [x] **4.4** Pure `chunkPage(page)`, part 1: new chunk at each heading of level ≤ 2, code blocks fenced inside their section, empty sections dropped, no headings → one chunk. Tests on small hand-made pages (15 min)
  - [x] **4.5** `chunkPage`, part 2: sections > 6,000 chars split at block boundaries; one block > 6,000 chars split at line boundaries. Tests on 2–3 real TikTok pages copied into `src/tests/fixtures/`, incl. the 249K-char page: every chunk ≤ 6,000, no text lost (15 min)
  - [x] **4.6** `DocsIngestService.ingestPage(sourceId, page)` per AD-10 step 1: hash equal → `unchanged`, nothing written; else one transaction: delete old vectors, FTS rows, chunks → upsert page, insert chunks (`embedded = 0`) + FTS rows. Tests count all 4 doc tables: insert, unchanged, changed (no orphans, R-6), forced failure mid-page leaves the old page intact (15 min)
  - [x] **4.7** `ingestBatch(sourceName, pages)`: creates the source if new, validates each page, rejects bad ones alone with a reason, returns `{ inserted, updated, unchanged, rejected }` + tests (10 min)
  - [x] **4.8** `buildChunkText(pageTitle, heading, content)` (pure, `title: {page} > {heading} | text: {content}`) + `embedChunk` in `EmbeddingService`; `DocsEmbedWorker.processNext()` per AD-10 step 2 (pick one `embedded = 0`, embed outside the transaction, then check the chunk still exists, insert vector, set `embedded = 1`). Tests with a fake embedder: embeds one, returns false when the queue is empty, discards the vector when the chunk was replaced meanwhile (15 min)
  - [x] **4.9** Worker loop started in `app.ts` after warm-up: one chunk at a time, waits when the queue is empty, a failed embed is logged and retried later (never crashes the app). Test: 3 queued chunks → all embedded; a failing embed leaves the chunk at `embedded = 0` (15 min)
  - [x] **4.10** `INGEST_TOKEN` in `appConfig` + start checker (≥ 32 chars, different from `MCP_TOKEN`); auth middleware accepts `Authorization: Bearer` or `X-API-KEY`; `isValideBearer` returns false for an empty expected key. Tests (15 min)
  - [x] **4.11** `docs-controller.ts`: `POST /api/docs/pages` (token check first, then `express.json({ limit: "6mb" })` on this route only, at most 50 pages), `GET /api/docs/status` (counts per source + queue length). HTTP tests: `MCP_TOKEN` → 401, 5 MB body accepted, 51 pages → 400, one bad page rejected alone (15 min)
  - [x] **4.12** Real run on the laptop: send ~20 saved TikTok pages with a small script, watch the queue drain; measure ms per chunk and RAM (input for R-7) (15 min)
    - **Result (2026-12-05):** 20 campaign / ad group pages (445 KB) → `200` in 77 ms, 0 rejected, 99 chunks. The worker drained them in 53.4 s (**~540 ms per chunk** on the laptop CPU), 0 errors. Server memory peaked at **1.46 GB** while embedding (~1.15 GB idle with the model). Re-sending the same batch: 20 `unchanged`, 29 ms. Estimate for all 944 pages (4,416 chunks): ~40 min on the laptop; the NAS CPU is slower, measured in M7.

## Milestone 5: Docs: search and tools ✅ (completed 2026-12-05; eval target carried to M6)
- **Goal:** an agent answers TikTok API questions from the docs (AD-11, AD-12, AD-13).
- **Acceptance:**
  - [x] `buildFtsQuery` is pure; hostile input (`" * ( NEAR - AND`, empty, 5,000 chars) never throws on a real FTS5 table.
  - [x] RRF merge tested with hand-made vectors and FTS rows: a chunk found by both sides ranks first.
  - [x] The 5 tools are registered through `toolLogger.run`, with agent-ready descriptions and capped outputs (`nextCursor`).
  - [ ] *(carried to M6: baseline 10/15, the misses are data gaps and follow-up questions without context)* A question set of ~15 real TikTok questions, written **before** tuning: the right page is in the top 5 for ≥ 13. Exact-term queries hit in the top 3. Started in [EVAL-TIKTOK.md](EVAL-TIKTOK.md): 6 owner questions (2026-12-05), one of which (rate limits) has no page yet and must get an honest "not in the docs".
  - [x] Claude Code connected over the LAN answers 3 real questions with correct URLs. (6 answered, 5 fully correct, see PROGRESS 5.7.)
- **Tasks** (each ends with `npm test` green and one commit `M5.<n> done: …`):
  - [x] **5.1** Pure `buildFtsQuery(text)` (AD-12): lower-case, split on whitespace, keep `[a-z0-9_/.-]`, quote each word, join with `OR`, max 12 words, empty → `null`. Tests: hostile strings and a 5,000-char string run against a real FTS5 table on `:memory:` without throwing; `optimization_goal` and `/adgroup/create/` still match (15 min)
  - [x] **5.2** `DocsSearchService`: `keywordSearch(text, sourceId?, k)` (FTS5 `bm25` order + `snippet()`) and `vectorSearch(vector, sourceId?, k)` (KNN with the AD-6 `IN` source filter), each returning ranked chunk ids. Tests with hand-made vectors and rows, incl. the source filter inside the KNN (15 min)
  - [x] **5.3** Pure `mergeByRank(lists, k = 60)` (RRF, AD-11) + `searchDocs(query, source?, limit = 8, max 20)`: validate, resolve the source (unknown → 404 naming the known sources), embed the query, run both sides (top 30 each), merge, return `{ chunkId, source, pageTitle, heading, url, snippet, score }`. A model failure stays an error (no silent keyword-only fallback). Tests: a chunk found by both sides ranks first; a vector-only chunk gets a 300-char snippet (15 min)
  - [x] **5.4** `DocsReadService`: `getChunk(id)`, `getPage(source, slug, cursor?)` (chunks in order, ≤ 40,000 chars per part, `nextCursor` = next ordinal), `listSources()` (pages, chunks, pendingEmbeddings), `listPages(source, prefix?, cursor?)` (capped, `nextCursor`). Tests incl. the 187K-char `location-ids` page read in parts with nothing lost (15 min)
  - [x] **5.5** Register `search_docs`, `get_doc_chunk`, `get_doc_page`, `list_doc_sources`, `list_doc_pages` through `toolLogger.run`, with agent-ready descriptions (search first, then read the chunk; cite the URL; say "not documented" when nothing relevant is found). `tools/list` test: 10 tools (15 min)
  - [x] **5.6** `npm run eval`: runs every question in `EVAL-TIKTOK.md` (kept as `src/eval/tiktok-eval.json`) through `searchDocs` on the real DB and prints top-5 hit and rank per question. Add ~4 exact-term questions. Baseline before any tuning (15 min)
  - [x] **5.7** Claude Code over MCP answers 3 owner questions from the set with correct URLs and honest "not documented" parts; note what to tune (15 min)

## Milestone 6: rag-tok: slim scraper + sender ✅ (completed 2026-12-11; eval target not met, carried to M11)
- **Goal:** the scraper project only scrapes and sends; it lives on GitHub with no secrets.
- **Acceptance:**
  - [x] OpenAI, LlamaIndex, `pg`, the Express query route and the Frontend are removed; `npm run scrape` still matches the saved pages.
  - [x] `npm run send` posts `data/pages` in batches (≤ 50 pages / 5 MB), retries a failed batch, prints the server's counts, and is safe to re-run.
  - [ ] *(carried to M11)* After the rescrape, re-send all pages and re-run `npm run eval`: target 13/15 in the top 5 (carried from M5). Result: **9/15** on 1,260 pages; the misses are follow-up questions that do not name the API family, and the new corpus has near-identical pages in other families. The same questions with the family named hit 5/5 (EVAL-TIKTOK.md).
  - [x] The scraper follows the real link of each sidebar item, not a URL built from the title: today 45 repeated titles ("Overview", "FAQs", "Authentication", "Rate limits", …) hide the section-specific pages (e.g. the Accounts API rate limits). The 101 pages that came back empty are retried and the rest explained (EVAL-TIKTOK.md note). Result: 1,260 pages, 0 empty, 0 failed; only the "Ads" folder item has no page. One item ("Get partners by an asset") opens v2.0; it is scraped at v1.3.
  - [x] No secret anywhere in the history: `.env.example` holds placeholders only; the leaked Railway password is rotated or the DB deleted (the owner deleted the Railway DB).
  - [x] Pushed to `github.com/Yonathangurevich/rag-tok`; the README documents the ingest contract.

## Milestone 7: Docker on the NAS
- **Goal:** the service runs on the NAS 24/7 with the TikTok docs fully embedded.
- **Acceptance:** survives a container restart and a NAS reboot; data persists on the volume; full ingest done, with embed time and RAM measured (R-2, R-7); Claude Code connects from the LAN and over the VPN.

## Milestone 8: Public access
- **Goal:** the same MCP works from claude.ai and the phone app (AD-14).
- **Acceptance:** first task checks whether claude.ai and the phone app can send a static header (if not: minimal OAuth for them only); `/mcp` accepts `Authorization: Bearer` or `X-API-KEY`, else `401`; only `/mcp` is public; rate limit on `/mcp`; `/api/docs/*` unreachable from the public hostname; claude.ai and the phone app call `search_docs` for real.

## Milestone 9: Entries: update and versions ✅ (completed 2026-12-11)
- **Goal:** the full versioning rules from the PRD.
- **Acceptance:** an update creates version n+1; an old version can be read exactly; a restore creates a new version; an update that fails partway changes nothing.

## Milestone 10: Entries: delete and list ✅ (completed 2026-12-11)
- **Goal:** the entries toolset is complete.
- **Acceptance:** a deleted entry is hidden from search, list and get, and its rows still exist; `list_entries` filters by tag.

## Milestone 11: Real-use tuning
- **Goal:** good search quality in daily use.
- **Acceptance:** after a week of real use, the tool descriptions are adjusted and the known issues are closed or deliberately deferred.

---

## Working agreement: implementation by sub-agents (from 2026-12-05)

Each task is small enough to be written by a Claude Haiku sub-agent and reviewed by Claude Opus before it is marked done.

1. **Spec (Opus):** the task, the exact files to touch, the acceptance checks, and the tests to add. Nothing outside the listed files.
2. **Implement (Haiku):** writes the code and the tests, runs `npm test`, and reports the diff, the test output, and anything it was unsure about.
3. **Review (Opus):** reads the diff against this file, ARCHITECTURE.md and the rules below; runs `npm test`; for key tests, a mutation check (break the code, the test must fail). Sends it back to Haiku with specific fixes, or accepts it.
4. **Record:** PROGRESS.md updated, one commit per task: `M<n>.<task> done: <what>`.

**Style rules the sub-agents follow** (match the existing code, do not "improve" it):
- One class per file with a singleton export: `export class X {…}` + `export const x = new X(…)`. Services get `Dal` (and the embedder) through the constructor.
- Plain parameterized SQL through `dal.executeRun / executeGet / executeAll` and `dal.transaction(fn)`. No ORM, no query builder, never string-concatenated values. **No `await` inside `transaction`.**
- Expected problems throw `ClientError(StatusCode.X, "agent-readable message")`. Every tool goes through `toolLogger.run`.
- Short `// what this step does:` comments above steps, as in `entry-service.ts`.
- Tests: `node:test` + `node:assert/strict`, a `setup()` helper, `new Dal(":memory:")`, a fake embedder. Only tests that check a rule from the PRD or ARCHITECTURE; no tests that only repeat the implementation.
- No new dependencies without asking.
