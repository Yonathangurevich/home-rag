import { test } from "node:test";
import assert from "node:assert/strict";
import { Dal } from "../../utils/dal";


test("docs schema creates all doc tables", () => {

    const db = new Dal(":memory:");

    // list every table and virtual table whose name starts with doc_:
    const rows = db.executeAll("select name from sqlite_master where name like 'doc_%'");
    const names = rows.map(r => r.name);

    for (const table of ["doc_sources", "doc_pages", "doc_chunks", "doc_chunks_fts", "doc_chunk_vectors"]) {
        assert.ok(names.includes(table), `${table} should exist after schema load`);
    }

});

test("fts finds an exact API path and a snake_case field", () => {

    const db = new Dal(":memory:");

    // index two chunks: rowid 1 has the API path and a snake_case field, rowid 2 is unrelated:
    db.executeRun("insert into doc_chunks_fts(rowid, heading, content) values (?, ?, ?)",
        [1, "Create ad group", "POST /open_api/v1.3/adgroup/create/ sets optimization_goal"]);
    db.executeRun("insert into doc_chunks_fts(rowid, heading, content) values (?, ?, ?)",
        [2, "Rate limits", "Requests are limited per app and per advertiser."]);

    // search for the exact path segment, quoted so fts5 treats it as a phrase:
    const byPath = db.executeAll("select rowid from doc_chunks_fts where doc_chunks_fts match ?", ['"adgroup/create"']);
    assert.deepEqual(byPath.map(r => Number(r.rowid)), [1]);

    // search for the snake_case field, quoted so the underscore is not split as a separator:
    const byField = db.executeAll("select rowid from doc_chunks_fts where doc_chunks_fts match ?", ['"optimization_goal"']);
    assert.deepEqual(byField.map(r => Number(r.rowid)), [1]);

});

test("deleting a page cascades to its chunks", () => {

    const db = new Dal(":memory:");

    // insert one source, one page under it, and two chunks under that page:
    const source = db.executeRun("insert into doc_sources (name) values (?)", ["tiktok-business-api"]);
    const page = db.executeRun(
        "insert into doc_pages (source_id, slug, url, title, content_hash, scraped_at) values (?, ?, ?, ?, ?, ?)",
        [source.lastInsertRowid, "adgroup-create", "https://example.com/adgroup-create", "Create ad group", "hash-1", "2026-12-05"]
    );
    db.executeRun("insert into doc_chunks (page_id, ordinal, heading, content) values (?, ?, ?, ?)",
        [page.lastInsertRowid, 0, "Create ad group", "first chunk"]);
    db.executeRun("insert into doc_chunks (page_id, ordinal, heading, content) values (?, ?, ?, ?)",
        [page.lastInsertRowid, 1, "Request", "second chunk"]);

    // delete the page; its chunks should go with it through ON DELETE CASCADE:
    db.executeRun("delete from doc_pages where id = ?", [page.lastInsertRowid]);

    const result = db.executeGet("select count(*) as c from doc_chunks");
    assert.equal(result.c, 0, "doc_chunks should be empty after the page is deleted");

});
