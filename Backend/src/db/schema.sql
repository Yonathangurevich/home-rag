-- Home RAG schema (SQLite + sqlite-vec).
-- Foreign keys are only enforced when "PRAGMA foreign_keys = ON" is set on the connection (done in dal.ts).

CREATE TABLE IF NOT EXISTS entries (
    id              TEXT PRIMARY KEY,                   -- UUID
    title           TEXT NOT NULL,
    description     TEXT NOT NULL,
    content         TEXT NOT NULL,                      -- full original text
    current_version INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at      TEXT
);

CREATE TABLE IF NOT EXISTS tags (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS entry_tags (
    entry_id TEXT    NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    tag_id   INTEGER NOT NULL REFERENCES tags(id)    ON DELETE CASCADE,
    PRIMARY KEY (entry_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_entry_tags_tag ON entry_tags(tag_id);

-- Immutable full snapshots, one row per version:
CREATE TABLE IF NOT EXISTS entry_versions (
    entry_id      TEXT    NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
    version       INTEGER NOT NULL,
    title         TEXT    NOT NULL,
    description   TEXT    NOT NULL,
    content       TEXT    NOT NULL,
    tags_snapshot TEXT    NOT NULL DEFAULT '[]',        -- JSON array, e.g. ["typescript","auth"]
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (entry_id, version)
);

-- One current searchable embedding per entry (sqlite-vec):
-- 768 = output size of EmbeddingGemma 2. Vectors are bound as Float32Array.
CREATE VIRTUAL TABLE IF NOT EXISTS entry_vectors USING vec0(
    entry_id      TEXT PRIMARY KEY,                     -- = entries.id
    embedding     FLOAT[768] distance_metric=cosine     -- appConfig.embeddingDimensions = 768
);

-- Documentation sources (ARCHITECTURE AD-9, AD-10):

CREATE TABLE IF NOT EXISTS doc_sources (
    id         INTEGER PRIMARY KEY,
    name       TEXT    NOT NULL UNIQUE,                 -- e.g. "tiktok-business-api"
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS doc_pages (
    id           INTEGER PRIMARY KEY,
    source_id    INTEGER NOT NULL REFERENCES doc_sources(id) ON DELETE CASCADE,
    slug         TEXT    NOT NULL,
    url          TEXT    NOT NULL,
    title        TEXT    NOT NULL,
    content_hash TEXT    NOT NULL,                     -- sha256 of the sent page, used to skip unchanged pages
    scraped_at   TEXT    NOT NULL,
    updated_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    UNIQUE (source_id, slug)
);

-- AUTOINCREMENT: a chunk id is never reused after a page is re-sent, so the embed worker
-- (and an agent holding a chunk id) can never mix up an old chunk with a new one:
CREATE TABLE IF NOT EXISTS doc_chunks (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    page_id  INTEGER NOT NULL REFERENCES doc_pages(id) ON DELETE CASCADE,
    ordinal  INTEGER NOT NULL,                         -- position in the page, from 0
    heading  TEXT    NOT NULL,
    content  TEXT    NOT NULL,
    embedded INTEGER NOT NULL DEFAULT 0,               -- 0 = waiting for the embed worker, 1 = vector stored
    UNIQUE (page_id, ordinal)
);

CREATE INDEX IF NOT EXISTS idx_doc_chunks_pending ON doc_chunks(embedded);

-- rowid = doc_chunks.id. Rows are written and deleted explicitly by the ingest
-- service (virtual tables do not cascade):
CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunks_fts USING fts5(heading, content);

-- One embedding per doc chunk (sqlite-vec). Same 768-dim cosine setup as entry_vectors:
CREATE VIRTUAL TABLE IF NOT EXISTS doc_chunk_vectors USING vec0(
    chunk_id      INTEGER PRIMARY KEY,                 -- = doc_chunks.id
    embedding     FLOAT[768] distance_metric=cosine    -- appConfig.embeddingDimensions = 768
);
