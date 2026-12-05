import assert from "node:assert/strict";
import test from "node:test";
import { ClientError } from "../../models/client-error";
import { DocPageModel } from "../../models/doc-page-model";
import { DocsIngestService } from "../../services/docs-ingest-service";
import { appConfig } from "../../utils/app-config";
import { docChunker } from "../../utils/doc-chunker";
import { Dal } from "../../utils/dal";

function setup(chunker: Pick<typeof docChunker, "chunkPage"> = docChunker) {

    // new memory dal connection:
    const dal = new Dal(":memory:");

    // one source to ingest into:
    dal.executeRun("insert into doc_sources (name) values ('test')");
    const sourceId = dal.executeGet("select id from doc_sources where name = 'test'").id;

    // new docs ingest service:
    const service = new DocsIngestService(dal, chunker);

    // count each table:
    const counts = () => ["doc_pages", "doc_chunks", "doc_chunks_fts", "doc_chunk_vectors"]
        .map(t => dal.executeGet(`select count(*) as c from ${t}`).c);

    // return dal, service, sourceId and counts:
    return { dal, service, sourceId, counts };
}

// small base page, overridden by fields:
function makePage(fields: Partial<DocPageModel> = {}): DocPageModel {
    return new DocPageModel({
        title: "Page",
        slug: "page",
        url: "https://example.com/page",
        scrapedAt: "2026-12-05T00:00:00.000Z",
        blocks: [
            { type: "heading", level: 2, text: "A" },
            { type: "paragraph", text: "alpha text" },
            { type: "heading", level: 2, text: "B" },
            { type: "paragraph", text: "beta text" },
        ],
        ...fields,
    } as DocPageModel);
}

// fake vector for every chunk id:
function addVectors(dal: Dal, chunkIds: number[]) {
    for (const id of chunkIds) {
        dal.executeRun("insert into doc_chunk_vectors (chunk_id, embedding) values (?, ?)", [id, new Float32Array(768).fill(0.1)]);
    }
}

function chunkIdsOf(dal: Dal, pageId: number): number[] {
    return dal.executeAll("select id from doc_chunks where page_id = ? order by ordinal", [pageId]).map(r => r.id);
}

test("ingestPage inserts a new page with its chunks", () => {
    const { dal, service, sourceId, counts } = setup();

    const status = service.ingestPage(sourceId, makePage());

    assert.equal(status, "inserted");
    assert.deepEqual(counts(), [1, 2, 2, 0]);
    const chunks = dal.executeAll("select embedded from doc_chunks");
    assert.ok(chunks.every(c => c.embedded === 0));
    const hit = dal.executeAll(`select rowid from doc_chunks_fts where doc_chunks_fts match '"alpha"'`);
    const chunkA = dal.executeGet("select id from doc_chunks where heading = 'A'");
    assert.deepEqual(hit.map(r => r.rowid), [chunkA.id]);
});

test("ingestPage with the same page again writes nothing", () => {
    const { dal, service, sourceId } = setup();
    service.ingestPage(sourceId, makePage());

    const pagesBefore = dal.executeAll("select * from doc_pages");
    const chunksBefore = dal.executeAll("select * from doc_chunks");

    assert.equal(service.ingestPage(sourceId, makePage()), "unchanged");
    assert.deepEqual(dal.executeAll("select * from doc_pages"), pagesBefore);
    assert.deepEqual(dal.executeAll("select * from doc_chunks"), chunksBefore);
});

test("ingestPage with only a new scrapedAt is unchanged", () => {
    const { service, sourceId } = setup();
    service.ingestPage(sourceId, makePage());

    assert.equal(service.ingestPage(sourceId, makePage({ scrapedAt: "2026-12-06T00:00:00.000Z" })), "unchanged");
});

test("ingestPage on a changed page leaves no orphans", () => {
    const { dal, service, sourceId, counts } = setup();
    service.ingestPage(sourceId, makePage());
    const pageId = dal.executeGet("select id from doc_pages").id;
    addVectors(dal, chunkIdsOf(dal, pageId));

    const status = service.ingestPage(sourceId, makePage({
        blocks: [
            { type: "heading", level: 2, text: "A" },
            { type: "paragraph", text: "gamma text" },
        ],
    }));

    assert.equal(status, "updated");
    assert.deepEqual(counts(), [1, 1, 1, 0]);
    assert.deepEqual(dal.executeAll(`select rowid from doc_chunks_fts where doc_chunks_fts match '"alpha"'`), []);
    assert.equal(dal.executeAll(`select rowid from doc_chunks_fts where doc_chunks_fts match '"gamma"'`).length, 1);
});

test("ingestPage that fails mid-page leaves the old page intact", () => {
    const { dal, service, sourceId, counts } = setup();
    service.ingestPage(sourceId, makePage());
    const pageId = dal.executeGet("select id from doc_pages").id;
    addVectors(dal, chunkIdsOf(dal, pageId));
    const countsBefore = counts();
    const hashBefore = dal.executeGet("select content_hash from doc_pages").content_hash;

    // fake chunker returns two chunks with the same ordinal, which breaks UNIQUE (page_id, ordinal):
    const broken = new DocsIngestService(dal, {
        chunkPage: () => [
            { ordinal: 0, heading: "A", content: "x" },
            { ordinal: 0, heading: "B", content: "y" },
        ],
    });

    assert.throws(() => broken.ingestPage(sourceId, makePage({
        blocks: [{ type: "paragraph", text: "changed text" }],
    })));

    assert.deepEqual(counts(), countsBefore);
    assert.deepEqual(counts(), [1, 2, 2, 2]);
    assert.equal(dal.executeGet("select content_hash from doc_pages").content_hash, hashBefore);
});

test("ingestPage rejects an invalid page and writes nothing", () => {
    const { service, sourceId, counts } = setup();

    assert.throws(() => service.ingestPage(sourceId, makePage({ blocks: [] })), ClientError);
    assert.deepEqual(counts(), [0, 0, 0, 0]);
});

test("ingestPage keeps the same slug in two sources as two pages", () => {
    const { dal, service, sourceId, counts } = setup();
    dal.executeRun("insert into doc_sources (name) values ('other')");
    const otherId = dal.executeGet("select id from doc_sources where name = 'other'").id;

    assert.equal(service.ingestPage(sourceId, makePage()), "inserted");
    assert.equal(service.ingestPage(otherId, makePage()), "inserted");
    assert.equal(counts()[0], 2);
});

test("ingestBatch creates the source once and counts statuses", () => {
    const { dal, service, counts } = setup();
    const pageA = makePage({ slug: "a" });
    const pageB = makePage({ slug: "b" });

    assert.deepEqual(service.ingestBatch("tiktok", [pageA, pageB]), { inserted: 2, updated: 0, unchanged: 0, rejected: [] });
    assert.deepEqual(service.ingestBatch("tiktok", [pageA, pageB]), { inserted: 0, updated: 0, unchanged: 2, rejected: [] });
    assert.equal(dal.executeGet("select count(*) as c from doc_sources where name = 'tiktok'").c, 1);
    assert.equal(counts()[0], 2);
});

test("ingestBatch rejects one bad page alone and keeps the others", () => {
    const { service, counts } = setup();
    const pageA = makePage({ slug: "a" });
    const pageB = makePage({ slug: "b" });

    const result = service.ingestBatch("tiktok", [pageA, makePage({ slug: "bad", blocks: [] }), null, pageB]);

    assert.deepEqual(result, {
        inserted: 2,
        updated: 0,
        unchanged: 0,
        rejected: [
            { slug: "bad", reason: "page has no blocks." },
            { slug: "#2", reason: "page must be an object." },
        ],
    });
    assert.equal(counts()[0], 2);
});

test("ingestBatch rejects an invalid source name before writing anything", () => {
    const { dal, service, counts } = setup();

    assert.throws(() => service.ingestBatch("Bad Name", [makePage({ slug: "a" })]), ClientError);
    assert.equal(dal.executeGet("select count(*) as c from doc_sources").c, 1);
    assert.equal(counts()[0], 0);
});

test("ingestBatch rejects 0 pages and too many pages", () => {
    const { service } = setup();
    const tooMany = Array.from({ length: appConfig.ingestMaxPages + 1 }, () => makePage({ slug: "a" }));

    assert.throws(() => service.ingestBatch("tiktok", []), ClientError);
    assert.throws(() => service.ingestBatch("tiktok", tooMany), ClientError);
});

test("ingestBatch rethrows a non-ClientError instead of rejecting the page", () => {
    const broken = new DocsIngestService(new Dal(":memory:"), {
        chunkPage: () => { throw new Error("disk full"); },
    });

    assert.throws(() => broken.ingestBatch("tiktok", [makePage({ slug: "a" })]), /disk full/);
});

test("getStatus counts pages, chunks and pending chunks per source", () => {
    const { service } = setup();
    service.ingestBatch("tiktok", [makePage({ slug: "a" })]);

    assert.deepEqual(service.getStatus(), {
        sources: [
            { name: "test", pages: 0, chunks: 0, pending: 0 },
            { name: "tiktok", pages: 1, chunks: 2, pending: 2 },
        ],
    });
});
