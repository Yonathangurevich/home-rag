# PROGRESS: Home RAG

## Current Status
- **Phase:** 4, Guided implementation. PRD and ARCHITECTURE approved (2026-10-16).
- **Milestone 1 (Foundation): ✅ completed 2026-10-23.**
- **Milestone 2 (Tags, end to end over MCP): ✅ completed 2026-10-30.**
- **Milestone 3 (Save, get, search): ✅ completed 2026-12-05.**
- **Milestone 4 (Docs: storage and ingest): ✅ completed 2026-12-05.**
- **Current:** Milestone 5 (Docs: search and tools), **Task 5.6**: `npm run eval` baseline.
- **5.5 done (2026-12-05, Haiku + Opus review):** `tools/docs-tools-register.ts`: `search_docs`, `get_doc_chunk`, `get_doc_page`, `list_doc_sources`, `list_doc_pages`, each through `toolLogger.run`, zod types only, descriptions written by Opus (search then read the chunk, include exact names in the query, cite the url, say "not covered" instead of guessing, follow `nextCursor`). Registered after the entry tools. `tools/list` test: 10 tools + required inputs. `npm test`: 151 pass.
- **5.4 done (2026-12-05, Haiku + Opus review):** `services/docs-read-service.ts`: `getChunk(id)`, `getPage(source, slug, cursor)` (chunks from the cursor ordinal, ≤ 40,000 chars per part, at least one, `nextCursor` = next ordinal), `listSources()` (pages, chunks, pendingEmbeddings), `listPages(source, prefix?, cursor?)` (`substr` prefix, not `LIKE`; keyset paging by slug, 200 per call). 6 tests incl. the real `location-ids` page read in several parts equal to the chunker output, and 201 pages paged 200 + 1. Mutation check: prefix with `LIKE` fails the `ad_group` test. `npm test`: 150 pass.
- **5.3 done (2026-12-05, Haiku + Opus review):** `mergeByRank(lists, k = 60)` (RRF, ties keep first-seen order) + `searchDocs(query, source?, limit = 8)`: validate → resolve source (unknown → 404 listing known sources, before embedding) → keyword top 30 → embed → vector top 30 → merge → one query for metadata; snippet = FTS snippet, else first 300 chars + "…". A model error is an error (no keyword-only fallback). `embedder` private again. 8 tests. Checked: a heading-only FTS match still gets a content snippet (no blank snippets). Mutation check: RRF overwrite instead of sum fails the "found by both ranks first" test. `npm test`: 144 pass.
- **5.2 done (2026-12-05, Haiku + Opus review):** `services/docs-search-service.ts`: `keywordSearch(text, sourceId, k)` (`buildFtsQuery`, `bm25` order, `snippet()` 32 tokens) and `vectorSearch(vector, sourceId, k)` (KNN, source filter as `chunk_id in (subquery)` inside the KNN, AD-6). 7 tests. Mutation check: without the source filter, the `k = 1` test fails. `embedder` is temporarily `public` (unused until 5.3, `noUnusedLocals`). `npm test`: 136 pass.
- **5.1 done (2026-12-05, Haiku + Opus review):** `utils/fts-query.ts`: `buildFtsQuery(text)` lower-cases, keeps `[a-z0-9_/.-]`, drops words with no letter/digit, de-duplicates, max 12, quotes each word, joins with `OR`; nothing left → `null`. 7 tests on a real FTS5 table (exact API paths match, 13 hostile inputs never throw, `AND` is a plain word, 5,000-char input). Mutation check: without the quotes, 4 tests fail. `npm test`: 129 pass.
- **Full ingest on the laptop (2026-12-05):** all 944 pages sent in 19 batches (1.6 s): 924 inserted, 20 unchanged, 0 rejected, 4,416 chunks; embedding in the background (~40 min).
- **M5 question set started (2026-12-05):** the owner wrote 6 questions (video list → comments → order → rate limits → reply → reply length); pages and key facts checked by hand in `EVAL-TIKTOK.md`. Found while checking: the scraper builds URLs from sidebar titles, so 45 repeated titles hide their section-specific pages (Accounts API rate limits and authentication among them); 101 more pages were empty in the last run. Added to M6 acceptance.
- **4.12 done (2026-12-05, Opus):** real server, real model. 20 TikTok pages → 99 chunks, drained in 53.4 s (~540 ms/chunk), peak 1.46 GB, 0 errors; re-send → 20 unchanged. `data/rag.db` now holds these 20 pages (source `tiktok-business-api`). Found while restarting: stopping a background `npx tsx` task leaves the node process running on port 4000; the new server then logs "Listening" but gets no requests (old code answered 404). Kill the whole process tree before restarting.
- **4.11 done (2026-12-05, Haiku + Opus review):** `controllers/docs-controller.ts` (`DocsController(ingestService)`, so tests use `:memory:`): `POST /api/docs/pages` (ingest key first, then `express.json({ limit: "6mb" })`, `{ source, pages }` → `IngestResult`) and `GET /api/docs/status` (`getStatus()`: pages, chunks, pending per source). `ClientError` → its status + `{ error }`; anything else logged, 500 `{ error: "Internal error" }`. Registered in `startup.ts`. 8 tests (MCP key → 401, one bad page rejected alone, 5 MB body accepted, 51 pages → 422, status, real app route → 401 not 404, `getStatus` counts). Real `data/rag.db` checked: 0 pages before and after `npm test`. `npm test`: 122 pass.
- **4.10 done (2026-12-05, Haiku + Opus review):** `cyber.getKey` (Bearer, else `X-API-KEY`) + `cyber.isValidKey` (timing-safe; empty expected or empty key → false) replace `isValideBearer`; `/mcp` accepts `Authorization: Bearer` or `X-API-KEY`; `verifyIngestToken` with `appConfig.ingestToken` (wired in 4.11); start checker requires `INGEST_TOKEN` ≥ 32 chars and different from `MCP_TOKEN`. `INGEST_TOKEN` added to `Backend/.env` (generated, never printed). 7 tests. Note: removing the `!expected` check fails no test, because `!key` already rejects the only input an empty key could match; kept as defense in depth. `npm test`: 114 pass.
- **4.9 done (2026-12-05, Haiku + Opus review):** `docsEmbedWorker.start()/stop()`: one loop, one chunk at a time; empty queue → one `embed-worker status=drained chunks=… ms=…` line, wait `embedWorkerIdleMs` (5 s); failed embed → `embed-worker status=error …`, wait `embedWorkerErrorMs` (30 s), never throws out. Started in `app.ts` after listen. 3 tests (drains, survives failures, a second `start` adds no loop). `npm test`: 107 pass, exits cleanly.
- **4.8 done (2026-12-05, Haiku + Opus review):** `buildChunkText` (`title: {page} > {heading} | text: …`, no "X > X") + `embeddingService.embedChunk`; `services/docs-embed-worker.ts`: `pendingCount()`, `processNext()` picks the oldest queued chunk, embeds outside the transaction, then stores the vector only if the chunk is still queued. Haiku found that `INTEGER PRIMARY KEY` reuses deleted ids, so a replaced chunk could get the old id and a stale vector; fixed with `AUTOINCREMENT` on `doc_chunks.id` (also keeps chunk ids handed to agents stable). The empty doc tables in `data/rag.db` (created by test imports of the `dal` singleton) were dropped and recreated. 7 tests (format, one, drain, restart, replaced during embed, failing embed). Mutation check: without `AUTOINCREMENT`, the replaced-chunk test fails. `npm test`: 104 pass.
- **4.7 done (2026-12-05, Haiku + Opus review):** `ingestBatch(sourceName, pages)`: source name rule, 1..`appConfig.ingestMaxPages` (50) pages, source created on first use, each page validated + ingested alone; a `ClientError` rejects only that page (`{ slug | #i, reason }`), any other error fails the request (safe to retry: written pages come back `unchanged`). 5 tests. `npm test`: 98 pass.
- **4.6 done (2026-12-05, Haiku + Opus review):** `services/docs-ingest-service.ts`: `ingestPage(sourceId, page)` (sync): validate → sha256 of title, slug, url, blocks (not `scrapedAt`) → same hash = `unchanged`, nothing written → chunk → one transaction: delete old vectors + FTS rows per chunk id, delete chunks, update or insert the page, insert chunks (`embedded = 0`) + FTS rows. 7 tests (insert, unchanged, re-scrape unchanged, changed page with no orphans, failure mid-page leaves the old page incl. its vectors, invalid page, same slug in two sources). Mutation checks: without the vector delete, the orphan test fails; without the transaction, the mid-page test fails. `npm test`: 93 pass.
- **4.5 done (2026-12-05, Haiku + Opus review):** `appConfig.docChunkMaxChars = 6000`; `buildChunks` packs blocks up to the max, splits an oversized block alone at line boundaries (code pieces keep their fence), cuts a single over-long line as a last resort. 6 tests incl. 2 real fixture pages (`location-ids`: 43 chunks; `upload-products-via-a-json-schema`: 30). All 944 real pages: 4,416 chunks, median 954, p99 5,991, none over 6,000. Mutation check: packing up to 2 × max fails 3 tests. `npm test`: 86 pass.
- **4.4 done (2026-12-05, Haiku + Opus review):** `utils/doc-chunker.ts`: `docChunker.chunkPage(page)` (pure): sections at headings level ≤ 2, code fenced with its language, level ≥ 3 headings kept as `###`, empty sections dropped; `buildChunks` is the one place chunks are built. 7 tests. All 944 real pages: 3,363 chunks, median 695 chars, p90 5,008, 290 over 6,000 (max 187,322, `location-ids`), so 4.5 matters. 43 chunks under 50 chars (e.g. a bare "Response"): look at merging in M11. `npm test`: 80 pass.
- **4.3 done (2026-12-05, Haiku + Opus review):** `models/doc-page-model.ts`: `DocPageModel` (title, slug, url, scrapedAt, blocks; the top-level `text` is dropped) + `DocBlockModel`; zod rules, block errors prefixed `blocks[i]: `. 6 tests on a real fixture page (`tests/fixtures/download-exported-data.json`). All 944 saved TikTok pages validate. Mutation check: without the heading-level rule, its test fails. `npm test`: 73 pass.
- **4.2 done (2026-12-05, Haiku + Opus review):** `doc_sources`, `doc_pages` (unique `source_id + slug`, `content_hash`), `doc_chunks` (`embedded` 0/1, index on it), `doc_chunks_fts` (FTS5, rowid = chunk id), `doc_chunk_vectors` (vec0 768 cosine). 3 tests in `tests/db/schema.test.ts` (tables exist; FTS finds `"adgroup/create"` and `"optimization_goal"`; page delete cascades to chunks). Mutation check: without the cascade, the cascade test fails. `npm test`: 67 pass. Tasks 4.1–4.12 in MILESTONES.md.
- **3.8 done (2026-12-05, owner + Opus):** real model, Claude Code over HTTP. 3 items saved (a 40,921-char prompt, 2 code-templates). A fresh session asked "do I have something saved for logging MCP tools or similar?" and got both code-templates with correct summaries. DB check (read-only): tags and version-1 snapshots correct; the ToolLogger entry equals the source file except CRLF → LF, done by the client before sending (the server stores what it receives).
- **3.7b done (2026-12-05, Haiku + Opus review):** `tools/entry-tools-register.ts` registers `save_entry`, `get_entry`, `search_entries` through `toolLogger.run`; zod states types only (rules stay in the services); descriptions tell the agent that only title + description + tags are searched and to call `list_tags` first. `tests/http/tools-list.test.ts`: `tools/list` returns the 5 tools and their required inputs (works stateless, no `initialize`). Mutation check: without `registerSearchEntriesTool` the test fails. `npm test`: 64 pass.
- **3.7a done (2026-12-05, Haiku + Opus review):** `createMcpExpressApp` replaced by plain `express()` + the SDK's `localhostHostValidation()` (only when bound to localhost). No global JSON parser: `POST /mcp` runs `verifyToken` first, then `express.json({ limit: appConfig.mcpBodyLimit })` (`"4mb"`), so an unauthenticated body is never read. 5 HTTP tests in `tests/http/body-limit.test.ts` (300 KB → 200, 5 MB → 413, 5 MB without token → 401, foreign Host → 403, `/health` → 200). Mutation checks: old helper → 200 test fails; parser before auth → 401 test fails; no host validation → 403 test fails. `npm test`: 62 pass (3 runs).
- **Note for M7:** in Docker the app binds to `0.0.0.0`, so the localhost Host check is off. That is what lets the tunnel's public hostname through; the API key is the guard there.
- **3.6 done (2026-12-05, Haiku + Opus review):** `searchEntries` returns `{ id, title, description, tags, score }` with `score = 1 - distance` (the old `distance - 1` bug fixed); the tag is resolved before embedding. 9 tests replace the placeholder. The tag-filter test uses `limit 1` with the least-similar entry tagged, which proves the `IN` filter runs inside the KNN (AD-6), not after it. Mutation check: with `distance - 1`, the ordering test fails. `npm test`: 57 pass.
- **M3 done so far:** 3.1 (snippet/collections WIP and old `entries-service.ts` removed; plain `EntryModel` in `models/entry-model.ts` matching the schema + `tags: string[]`); 3.2 (`TagService.resolveTags`: normalize, de-duplicate, require ≥1, one error naming all unknown tags); 3.3 (zod rules + instance `validate()` on `EntryModel`, the user's choice; whitespace "required" tests for all three fields); 3.4 (`EntryService(dal, tagService, embedder)`, `saveEntry` per AD-3; 8 tests with a fake embedder via `setup()`: return value, 4 tables, version snapshot, clean tag names, unknown tag / blank title reject, model failure and wrong-size vector write nothing). Mutation check: without the transaction, the rollback test shows `[1, 1, 1, 0]`. 3.5 (`getEntry(id)`: filters `deleted_at is null`, tags via JOIN sorted by name, missing/deleted → 404 `ClientError`; 4 tests: tricky-content round trip, sorted tags, unknown id, deleted id). `npm test`: 48 pass.
- **Optional:** end `saveEntry` with `return this.getEntry(id)`. **3.4 leftovers:** remove the no-op `assert.doesNotThrow(() => entry)`; add the `calls` counter to the blank-title test.
- **M2 summary:** (token config, HTTP server, auth middleware, `tagService.normalizeTag`, `TagService(dal)` with `getAllTags` (sorted) + idempotent `addTag` on `:memory:`, tools `list_tags`/`add_tag` via async `toolLogger.run` (AD-8), verified with curl `tools/list` + `add_tag("bad name!")`; one log line per call `tool=… status=ok|client_error|internal_error ms=…`, no arguments logged). `npm test`: 20 pass. 2.8: MCP Inspector checks all passed; Claude Code (`claude mcp add`, local scope) called `list_tags`, then `add_tag("prompt")` unprompted, picking the name from the description's example.

## Decisions Made
| Decision | Choice |
|---|---|
| Consumer | MCP server for AI agents; no REST API |
| Embedded text | title + description + tags; content is never embedded |
| Grouping | tags only, managed list; collections dropped for the MVP |
| Who writes metadata | the calling agent; the backend calls no LLM |
| Hosting | Docker on a UGREEN NAS (x86_64, 8 GB RAM), Streamable HTTP |
| Access | LAN + VPN only, with a static bearer token |
| Versions | list, get and restore; a restore creates a new version |
| Delete | soft delete |
| Search results | metadata only; `get_entry` returns the content |
| Embedding model | EmbeddingGemma 2 (`onnx-community/embeddinggemma-2-ONNX`), q8, 768 dims, text-only |
| Prompt formats | query `task: search result \| query: …`; document `title: … \| text: {description} Tags: …` |
| Architecture | approved, see ARCHITECTURE.md AD-1 to AD-8 |
| Documentation sources (2026-12-05, approved) | new docs domain in home-rag: pages → chunks, chunk content embedded with EmbeddingGemma 2, hybrid FTS5 + vector search (PRD §9, ARCHITECTURE AD-9 to AD-15) |
| First docs source | TikTok Business API docs, sent by the `rag-tok` scraper (scrape + send only; OpenAI, LlamaIndex, Railway Postgres dropped) |
| Remote access (2026-12-05, approved) | 5th Cloudflare Tunnel on the owner's domain; `/mcp` needs the key as `Bearer` or `X-API-KEY`, else 401. claude.ai/phone header support verified in M8 task 1 |
| Order (2026-12-05) | finish M3 → docs (M4, M5) → rag-tok (M6) → Docker (M7) → public (M8) → versions/delete (M9, M10) |
| Implementation | Haiku sub-agents write each task; Opus reviews and verifies (MILESTONES.md, working agreement) |

## Completed Work
### M1: Foundation (2026-10-23)
- **Config** (`utils/app-config.ts`): `DATA_DIR` (default `Backend/data`), `dbPath`, `modelCacheDir`, `PORT`, `embeddingDimensions`.
- **DAL** (`utils/dal.ts`):
  - `new Dal(path)`, with `:memory:` for tests;
  - foreign keys + WAL; schema loaded from `src/db/schema.sql`;
  - `executeRun`/`Get`/`All`; `transaction(fn)`, which rolls back and rethrows the original error.
- **Schema** (`db/schema.sql`): `entries` (with `deleted_at`), `tags`, `entry_tags`, `entry_versions`, and `entry_vectors` (vec0, 768, cosine).
- **Embedding** (`services/embedding-service.ts`):
  - text-only EmbeddingGemma 2, cached in `data/models`;
  - pure `buildQueryText` / `buildDocumentText`;
  - `embedQuery` / `embedDocument` return `Float32Array`;
  - a failed load is retried on the next call;
  - `warmUp()` checks the dims and returns the load time in ms.
- **Startup** (`app.ts`): DB → warm up → "Ready". Exits with 1 on failure. Verified offline (fails clearly) and online (~3 s).
- **Tests:** `npm test` = `tsc --noEmit` + `node:test`. 5 tests: dal rollback/commit, the 2 prompt formats, and the retry. The rollback and retry tests were mutation-checked.

## Known Issues and Follow-ups
- Optional cleanups from the 1.10 review:
  - remove the no-op `.catch(err => { throw err })` and the dead `sqlVersion.length` check in `app.ts`;
  - use `${appConfig.embeddingDimensions}` in the `warmUp` error.
- Importing `dal.ts` opens the real DB (the singleton `dal`). Harmless in tests. Revisit when services get their `Dal` injected (M2.5).
- Old model cache in `node_modules/@huggingface/transformers/.cache` (1.2 GB) can be deleted.

- `.env`: CRLF line endings, quotes and spaces around `=`. Rewrite as `KEY=value` with LF before M6 (Docker `env_file`).
- Tool code lives in `src/tools/` (`mcp-server.ts`, `tag-tools-register.ts`, `tool-logger.ts`).

- Wrong token in Inspector shows "Dynamic Client Registration rejected (404 /register)": our 401 makes the client try OAuth, which we don't offer. Expected; optional `WWW-Authenticate: Bearer` header still pending.

- A soft-deleted entry that still had a vector would take a KNN slot (fewer than `limit` results). Not an issue once `delete_entry` removes the vector (PRD flow, M10); a test must cover it there.
- **rag-tok:** `.env.example` in the old tiktok-scraper project contains a real Railway Postgres password. Rotate it (or delete the Railway DB, which is now unused and empty) before anything is pushed.

- Start the dev server without piping through `grep`: the pipe buffers the output, so the `tool=… status=…` lines were not visible during 3.8.
- Embed worker: a chunk whose embed fails every time is retried every 30 s and blocks the queue behind it (oldest first). Not handled on purpose: a text-only model failing on one text is unlikely, and a "skip after N failures" rule would mark every chunk failed during a model outage. Watch the `status=error` lines in 4.12 and M7.
- A fresh clone needs `Backend/.env` with `MCP_TOKEN` (≥ 32 chars) or the 2 HTTP tests fail with 401.

## Blockers
- None. PRD §9, ARCHITECTURE §10 and the roadmap approved 2026-12-05.
