import assert from "node:assert/strict";
import test from "node:test";
import { DocPageModel } from "../../models/doc-page-model";
import { DocsIngestService } from "../../services/docs-ingest-service";
import { DocsSearchService } from "../../services/docs-search-service";
import { docChunker } from "../../utils/doc-chunker";
import { Dal } from "../../utils/dal";

function vec(...values: number[]): Float32Array {
    const v = new Float32Array(768);
    v.set(values);
    return v;
}

function setup() {

    // new memory dal connection:
    const dal = new Dal(":memory:");

    // ingest service and search service under test:
    const ingestService = new DocsIngestService(dal, docChunker);
    const searchService = new DocsSearchService(dal, { embedQuery: async () => vec(1) });

    // ingest one page into a source:
    const ingest = (sourceName: string, page: Partial<DocPageModel> & { slug: string; title: string; blocks: DocPageModel["blocks"] }) => {
        ingestService.ingestBatch(sourceName, [new DocPageModel({
            url: `https://example.com/${page.slug}`,
            scrapedAt: "2026-12-05T00:00:00.000Z",
            ...page,
        } as DocPageModel)]);
    };

    // look up a source id by name:
    const sourceId = (name: string): number => dal.executeGet("select id from doc_sources where name = ?", [name]).id;

    // look up a chunk id by heading and source name:
    const chunkId = (heading: string, sourceName: string): number => dal.executeGet(
        "select c.id as id from doc_chunks c join doc_pages p on p.id = c.page_id join doc_sources s on s.id = p.source_id where c.heading = ? and s.name = ?",
        [heading, sourceName]
    ).id;

    // store a vector for a chunk:
    const addVector = (id: number, v: Float32Array) => {
        dal.executeRun("insert into doc_chunk_vectors (chunk_id, embedding) values (?, ?)", [id, v]);
    };

    return { dal, searchService, ingest, sourceId, chunkId, addVector };
}

// the tiktok page with three sections, three chunks:
const tiktokBlocks: DocPageModel["blocks"] = [
    { type: "heading", level: 2, text: "Create an ad group" },
    { type: "paragraph", text: "POST /open_api/v1.3/adgroup/create/ sets optimization_goal" },
    { type: "heading", level: 2, text: "Rate limits" },
    { type: "paragraph", text: "QPS and QPM limits per app" },
    { type: "heading", level: 2, text: "Comments" },
    { type: "paragraph", text: "List comments on an owned video" },
];

// the other source with one section that shares a word with tiktok:
const otherBlocks: DocPageModel["blocks"] = [
    { type: "heading", level: 2, text: "Create an ad group" },
    { type: "paragraph", text: "optimization_goal in another source" },
];

test("keywordSearch finds the exact field and returns a snippet", () => {
    const { ingest, searchService, sourceId, chunkId } = setup();
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });
    ingest("other", { slug: "p2", title: "Other", blocks: otherBlocks });

    const results = searchService.keywordSearch("optimization_goal", sourceId("tiktok"), 10);

    assert.equal(results.length, 1);
    assert.equal(results[0].chunkId, chunkId("Create an ad group", "tiktok"));
    assert.match(results[0].snippet, /optimization_goal/);
});

test("keywordSearch ranks the best match first", () => {
    const { ingest, searchService, chunkId } = setup();
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });
    ingest("other", { slug: "p2", title: "Other", blocks: otherBlocks });

    const results = searchService.keywordSearch("list comments owned video", null, 10);

    assert.equal(results[0].chunkId, chunkId("Comments", "tiktok"));
});

test("keywordSearch without a source searches all sources", () => {
    const { ingest, searchService } = setup();
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });
    ingest("other", { slug: "p2", title: "Other", blocks: otherBlocks });

    const results = searchService.keywordSearch("optimization_goal", null, 10);

    assert.equal(results.length, 2);
});

test("keywordSearch returns nothing for text with no words", () => {
    const { ingest, searchService } = setup();
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });

    assert.deepEqual(searchService.keywordSearch('"*()', null, 10), []);
});

test("vectorSearch orders by distance", () => {
    const { ingest, searchService, sourceId, chunkId, addVector } = setup();
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });
    addVector(chunkId("Create an ad group", "tiktok"), vec(1, 0));
    addVector(chunkId("Rate limits", "tiktok"), vec(0, 1));
    addVector(chunkId("Comments", "tiktok"), vec(1, 1));

    const results = searchService.vectorSearch(vec(0, 1), sourceId("tiktok"), 3);

    assert.deepEqual(results.map(r => r.chunkId), [
        chunkId("Rate limits", "tiktok"),
        chunkId("Comments", "tiktok"),
        chunkId("Create an ad group", "tiktok"),
    ]);
});

test("vectorSearch applies the source filter inside the KNN", () => {
    const { ingest, searchService, sourceId, chunkId, addVector } = setup();
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });
    ingest("other", { slug: "p2", title: "Other", blocks: otherBlocks });

    // the other chunk is the closest to the query, the tiktok chunks are further away:
    addVector(chunkId("Create an ad group", "other"), vec(0, 1));
    addVector(chunkId("Create an ad group", "tiktok"), vec(1, 0));
    addVector(chunkId("Rate limits", "tiktok"), vec(1, 0));
    addVector(chunkId("Comments", "tiktok"), vec(1, 1));

    // k = 1: a filter applied after the KNN would return nothing here:
    const results = searchService.vectorSearch(vec(0, 1), sourceId("tiktok"), 1);

    assert.equal(results.length, 1);
    const tiktokIds = [
        chunkId("Create an ad group", "tiktok"),
        chunkId("Rate limits", "tiktok"),
        chunkId("Comments", "tiktok"),
    ];
    assert.ok(tiktokIds.includes(results[0].chunkId));
});

test("vectorSearch does not return chunks without a vector", () => {
    const { ingest, searchService, chunkId, addVector } = setup();
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });
    addVector(chunkId("Create an ad group", "tiktok"), vec(1));

    const results = searchService.vectorSearch(vec(1), null, 10);

    assert.deepEqual(results.map(r => r.chunkId), [chunkId("Create an ad group", "tiktok")]);
});
