# PRD: Home RAG

> Status: sections 1–8 **approved** (2026-10-16). section 9 (documentation sources) **approved** (2026-12-05). Items marked **[Assumption]** are not confirmed yet. Please confirm or correct them.

## 1. Background and Objectives

### Product Purpose
Home RAG is a personal, self-hosted memory for AI agents. It saves text items such as code templates and prompts, finds them later by meaning, and returns the exact original content.

### Problem Statement
Useful code snippets, templates and prompts end up scattered across projects and chats. Keyword search finds them only if you remember the exact words. Each AI agent session also starts from zero, with no access to what was saved before.

### Proposed Solution
An MCP server running on a home NAS. Any MCP-capable agent, such as Claude Code or Claude Desktop, can:
- save an item with an agent-written title, description and tags;
- search items by meaning, using the title, description and tags;
- get back the full content, exactly as it was saved;
- update items, with every version kept.

### Goals and Success Criteria
- For a natural-language request, the right item appears in the **top 5** search results.
- Content comes back **byte-for-byte identical** to what was saved.
- No update ever loses data: every previous state can be viewed and restored.
- The server works with any MCP client without client-specific code.
- It runs reliably in Docker on the NAS, within 8 GB RAM.

## 2. Consumers and Use Cases

### Backend Consumers
- **MCP clients** (AI agents) on the home LAN, or reaching it through a VPN.
- The **owner**, only indirectly through an agent. There is a single user.

### Use Cases and Stories
1. **Save:** "Save this as a template." The agent writes the title, description and tags, then saves the content.
2. **Find and use:** "Do I have a JWT auth service?" The agent searches, picks the best match and fetches its content.
3. **Find within a category:** "Find a prompt for code review." The agent searches with the tag filter `prompt`.
4. **Browse:** "What code templates do I have?" The agent lists entries by tag.
5. **Update:** "Update my auth template with this new version." A new version is created and the old one is kept.
6. **History:** "What did this look like before?" The agent lists the versions, views an old one, or restores it.
7. **Manage tags:** the agent lists the existing tags and adds a new one when a new category is needed.
8. **Delete:** "Remove that entry." It is hidden from search, but nothing is permanently lost.

## 3. System Behavior and Data Flows

### High-Level Behavior
The backend calls **no LLM**. All titles, descriptions and tag choices come from the calling agent. The backend validates, embeds, stores and searches.

The searchable text of an entry is **title + description + tags only**. The content is never embedded. It is stored and returned unchanged.

### Main Flows
- **Save:** validate the input → embed the metadata → in one transaction: insert the entry, its tag links, a version 1 snapshot and its vector.
- **Update:** validate the partial fields → build the new state → embed its metadata → in one transaction: save the snapshot, write the new state, `current_version + 1`, and replace the vector.
- **Search:** embed the query → nearest-neighbour search (with an optional tag filter) → return metadata and a score for each match.
- **Get:** return the full entry, including its content.
- **Restore version:** an update whose new state is copied from an old snapshot. It creates a **new** version, so history is never rewritten.
- **Delete:** a soft delete. Set `deleted_at` and remove the vector.

### Inputs and Outputs
- **Inputs:** title, description, content, tag names, search query, IDs and version numbers.
- **Outputs:** JSON tool results (metadata lists, full entries, version lists) or clear tool errors.

### Data Lifecycle
- Entries are created and updated many times.
- Versions are immutable once written.
- A deleted entry stays in the DB, hidden from all tools.
- Tags are created explicitly and are never deleted in the MVP.

### External Interactions
- MCP clients over Streamable HTTP.
- A local embedding model running in-process.
- No external APIs.

## 4. Functional Requirements

### MVP MCP Tools
| Tool | Input | Output |
|---|---|---|
| `search_entries` | `query`, `tag?`, `limit?` | `[{ id, title, description, tags, score }]` |
| `get_entry` | `id` | full entry, including `content` and `currentVersion` |
| `list_entries` | `tag?` | `[{ id, title, description, tags, currentVersion, updatedAt }]` |
| `save_entry` | `title`, `description`, `content`, `tags[]` | the created entry (version 1) |
| `update_entry` | `id` + any of `title`, `description`, `content`, `tags[]` | the updated entry |
| `delete_entry` | `id` | confirmation |
| `list_tags` | none | `[name]` |
| `add_tag` | `name` | the created tag |
| `list_versions` | `id` | `[{ version, title, createdAt }]` |
| `get_version` | `id`, `version` | the full snapshot |
| `restore_version` | `id`, `version` | the updated entry (with a new version number) |

### Business Rules
1. A new entry starts at version 1, and that state is saved as snapshot v1.
2. Every successful update, including a metadata-only one, does all of the following:
   - re-embeds the metadata;
   - saves a snapshot;
   - increments `current_version`;
   - replaces the vector.
3. All database writes for one operation are **atomic**. If any step fails, the entry stays exactly as it was.
4. The embedding is generated **before** any write. If embedding fails, nothing is written.
5. Deleted entries are invisible to `search`, `list`, `get` and `update`.
6. Snapshots are complete copies: title, description, content and tags.
7. **[Assumption]** Tag names are lowercase kebab-case, e.g. `code-template`.
8. **[Assumption]** An entry needs at least 1 tag. Unknown tags are rejected with an error that lists the valid tags. The agent must call `add_tag` on purpose, which prevents near-duplicate tags.
9. **[Assumption]** Search defaults to 5 results, with a maximum of 20.
10. **[Assumption]** Content is limited to about 1 MB. Title is limited to 200 characters and description to 2000 characters.
11. **[Assumption]** An update that changes nothing still creates a new version, following the original spec.

### Edge Cases
- `get_entry`, `update_entry` or `delete_entry` called with an unknown or deleted id → "not found" error.
- `get_version` or `restore_version` called with a version that doesn't exist → "not found" error.
- `add_tag` called with an existing name → it returns the existing tag (idempotent) and does not error.
- Searching with a tag that no entry has → an empty list, not an error.
- An empty search query → a validation error.

### Error Handling
- Errors are returned as MCP tool errors with a clear, agent-readable message, e.g. "Unknown tag 'prompts'. Valid tags: prompt, code-template".
- Internal errors are logged on the server. The client gets a generic message without stack traces.

### Acceptance Criteria
- An entry saved and then fetched with `get_entry` returns identical content.
- After an update, `list_versions` shows the old version and `get_version` returns its exact old state.
- A failure forced mid-update (e.g. embedding throws) leaves the entry and its version unchanged.
- A deleted entry doesn't appear in search or list results, and its rows still exist in the DB.
- A search with `tag` returns only entries that have that tag.
- A request without a valid bearer token is rejected.

## 5. Non-Functional Requirements

### Security and Privacy
- A static bearer token, from an environment variable, is required on every request.
- The server is reachable only on the LAN or over a VPN, never exposed to the public internet. **Changed by §9:** `/mcp` is also reachable publicly through a Cloudflare Tunnel, protected by the API key (see §9 Security).
- All tool input is validated with zod.
- SQL is always parameterized.

### Performance and Reliability
- **[Assumption]** A search responds in under about 1 second on the NAS.
- The embedding model is loaded once and reused.
- The SQLite file lives on a mounted Docker volume, so it survives container rebuilds.
- Writes are atomic transactions.

### Concurrency
- There is a single user. Node runs SQLite writes one at a time.
- Embedding is async and happens outside transactions, so it never holds a write open.

### Observability and Maintainability
- Each tool call is logged with its name, duration and success or error.
- Code is layered **MCP tools → services → dal**, so the services don't depend on the transport.

### Data Integrity and Recovery
- Foreign keys are enforced.
- Versions are immutable, and deletes are soft.
- Backups rely on NAS volume snapshots (out of scope for the app).

## 6. Technical Constraints
- **Runtime:** Node 26 + TypeScript, running in Docker on a UGREEN NAS with 8 GB RAM.
- **Database:** SQLite through `node:sqlite`, with the `sqlite-vec` 0.1.9 extension.
- **Embeddings:** EmbeddingGemma 2 (`onnx-community/embeddinggemma-2-ONNX`) through `@huggingface/transformers` 4.3.1, using q8 on the CPU. Vectors are 768-dimensional (`text_config.embedding_dim`).
- **Transport:** MCP over Streamable HTTP.
- **Budget:** no paid APIs or services.
- **Existing code:** `Backend/src/utils/dal.ts` and `Backend/src/assets/db/schema.sql` (needs updating, see PROGRESS.md).

## 7. Out of Scope

### Excluded
- Any UI or frontend, and a REST API.
- Multiple users. (Public exposure and OAuth: now in scope, see §9.)
- Backend-side LLM calls (e.g. auto-generated descriptions).
- Embedding the content, chunking, hybrid keyword search **for entries**. (Documentation sources do all three, see §9.)

### Deferred
- Collections or projects.
- An undelete tool. In the MVP, a delete is undone manually in SQL.
- Renaming, merging or deleting tags.
- Automated backups or export.
- Re-embedding all entries after a model change.

## 8. Open Questions and Assumptions

### Unresolved Decisions
- ~~Which embedding model?~~ **Resolved:** EmbeddingGemma 2, not 300m. Still to verify: that it runs through the `feature-extraction` pipeline, and which task-prefix format it expects.
- ~~NAS CPU architecture?~~ **Resolved:** x86_64. The prebuilt binaries are supported.

### Explicit Assumptions
These are all the items marked **[Assumption]** in sections 4 and 5. Please confirm or correct each one.

### Risks Requiring Investigation
- **Model on the NAS:** RAM use and cold-start time.
- ~~**Tag filter with nearest-neighbour search**~~ **Resolved** in ARCHITECTURE.md AD-6: a KNN query with `entry_id IN (...)` gives exact results, verified.
- **Search quality:** it depends on agents writing good descriptions. The tool descriptions must guide them.

## 9. Extension: Documentation sources (approved 2026-12-05)

### Purpose
Make scraped documentation sites searchable by AI agents through the same MCP server. The first source is the **TikTok Business API docs** (944 pages, ~8.5M characters, ~2,000 code examples), scraped by a separate project (`rag-tok`) that sends the pages to the NAS.

### Why entries don't fit
An entry is a short item with an agent-written description, and only its metadata is embedded. A documentation page has no description: the answer is *inside* the content, and agents search for exact terms such as `/adgroup/create/` or `optimization_goal`. So documentation gets its own domain: pages split into chunks, the chunk content embedded, plus keyword search.

### Consumers and Use Cases
1. **Ask the docs:** "How do I create a lead-generation ad group?" The agent calls `search_docs`, reads the best chunks, and answers with the page URL.
2. **Exact term:** "What values can `optimization_goal` take?" Keyword search finds the exact field, even where meaning-based search ranks it low.
3. **Read a whole page:** the agent opens a page in order, in parts if it is long.
4. **Browse:** the agent lists sources and the pages of a source.
5. **Refresh:** the scraper re-sends pages. Unchanged pages are skipped, and changed pages are replaced.
6. **Anywhere:** the owner asks from Claude Desktop, Claude Code, claude.ai or the phone app.

### Main Flows
- **Ingest:** the scraper sends `POST /api/docs/pages` with a batch of pages. For each page the server compares a content hash and skips it if unchanged; otherwise it splits the page into chunks and, in one transaction, replaces the page, its chunks and their keyword index. The chunks are queued for embedding.
- **Embed (background):** a worker embeds queued chunks one at a time and writes each vector. Keyword search works immediately; meaning-based search fills in as vectors arrive.
- **Search:** keyword search and vector search run separately and are merged into one ranking. Results are metadata and a short snippet, never the full chunk.
- **Read:** `get_doc_chunk` returns one chunk in full; `get_doc_page` returns a page's chunks in order, in parts.

### MCP Tools
| Tool | Input | Output |
|---|---|---|
| `search_docs` | `query`, `source?`, `limit?` | `[{ chunkId, source, pageTitle, heading, url, snippet, score }]` |
| `get_doc_chunk` | `chunkId` | `{ chunkId, pageTitle, heading, url, content }` |
| `get_doc_page` | `source`, `slug`, `cursor?` | `{ title, url, chunks: [...], nextCursor }` |
| `list_doc_sources` | none | `[{ name, pages, chunks, pendingEmbeddings }]` |
| `list_doc_pages` | `source`, `prefix?`, `cursor?` | `{ pages: [{ slug, title }], nextCursor }` |

### Business Rules
1. Documentation is **read-only over MCP**. Only the ingest endpoint writes it.
2. A page is identified by `(source, slug)`. Re-sending a page with the same content hash changes nothing.
3. Replacing a page is **atomic**: its old chunks, keyword rows and vectors are removed in the same transaction that writes the new ones.
4. Chunks follow the page's headings (a chunk never cuts a code example from the section it belongs to). A section longer than the chunk limit is split at block boundaries.
5. Search defaults to 8 results, maximum 20.
6. One tool response is capped at ~40,000 characters; longer pages are returned in parts with a `nextCursor`.
7. Any text the agent sends as a query is treated as plain words. Characters that mean something in the keyword-search syntax can never cause an error.
8. Pages missing from a new scrape are **not** deleted automatically (deferred).

### Acceptance Criteria
- After ingesting the TikTok docs, for a set of ~15 real questions written in advance, the right page is in the **top 5** for at least 13.
- A search for an exact field or endpoint name (e.g. `optimization_goal`, `/adgroup/create/`) returns a chunk containing it in the top 3.
- Re-sending all pages unchanged writes nothing and embeds nothing.
- A query full of special characters (`"`, `*`, `(`, `NEAR`, `-`) returns results or an empty list, never an internal error.
- An ingest batch that fails part-way leaves every page either fully old or fully new.
- The MCP works from Claude Code and Desktop, and from claude.ai and the phone app (see Security).

### Security
- `/mcp` requires the API key, sent as `Authorization: Bearer <key>` **or** `X-API-KEY: <key>`. Anything else gets `401 Unauthorized`. The same rule applies on the LAN and through the tunnel.
- The public hostname exposes only `/mcp`. `/api/docs/*` (ingest) is LAN-only and needs its own `INGEST_TOKEN`, sent the same two ways.
- **To verify first in M8:** whether claude.ai and the phone app can send a static header. If they only support OAuth, OAuth is added for those clients **in front of** the same key check, and the key stays required for every other client.

### Out of Scope (docs)
- Writing or editing docs through MCP.
- Automatic deletion of pages that disappear from the site.
- Re-ranking with an LLM, or any backend LLM call.
- A scraper inside home-rag: scraping stays in `rag-tok`.
