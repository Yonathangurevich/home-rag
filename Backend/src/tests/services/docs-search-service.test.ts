import assert from "node:assert/strict";
import test from "node:test";
import { DocPageModel } from "../../models/doc-page-model";
import { DocsIngestService } from "../../services/docs-ingest-service";
import { DocsSearchService, mergeByRank } from "../../services/docs-search-service";
import { ClientError } from "../../models/client-error";
import { docChunker } from "../../utils/doc-chunker";
import { Dal } from "../../utils/dal";

function vec(...values: number[]): Float32Array {
    const v = new Float32Array(768);
    v.set(values);
    return v;
}

function setup(embedder: { embedQuery: (query: string) => Promise<Float32Array> } = { embedQuery: async () => vec(1) }) {

    // new memory dal connection:
    const dal = new Dal(":memory:");

    // ingest service and search service under test:
    const ingestService = new DocsIngestService(dal, docChunker);
    const searchService = new DocsSearchService(dal, embedder);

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

test("mergeByRank ranks a shared id first and keeps first seen order on ties", () => {
    // id 3 is found by both lists, so it ranks first:
    const merged = mergeByRank([[1, 2, 3], [4, 3, 5]]);
    assert.equal(merged[0].chunkId, 3);
    assert.deepEqual(merged.map(m => m.chunkId).sort(), [1, 2, 3, 4, 5]);

    // equal scores keep the order they were first seen in:
    const tied = mergeByRank([[1], [2]]);
    assert.deepEqual(tied.map(m => m.chunkId), [1, 2]);
    assert.equal(tied[0].score, 1 / 61);
});

test("searchDocs merges the keyword and vector sides", async () => {
    const { ingest, searchService, addVector, chunkId } = setup({ embedQuery: async () => vec(0, 1) });
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });
    ingest("other", { slug: "p2", title: "Other", blocks: otherBlocks });

    // the vector side ranks Comments first, the keyword side only finds the ad group:
    addVector(chunkId("Comments", "tiktok"), vec(0, 1));
    addVector(chunkId("Create an ad group", "tiktok"), vec(1, 0));
    addVector(chunkId("Rate limits", "tiktok"), vec(1, 0));

    const results = await searchService.searchDocs("optimization_goal", "tiktok");

    const headings = results.map(r => r.heading);
    assert.ok(headings.includes("Create an ad group"));
    assert.ok(headings.includes("Comments"));
    for (const r of results) {
        assert.equal(r.source, "tiktok");
        assert.equal(r.pageTitle, "Ads");
        assert.ok(r.url);
        assert.ok(r.snippet.trim().length > 0);
    }
});

test("searchDocs ranks a chunk found by both sides first", async () => {
    const { ingest, searchService, addVector, chunkId } = setup({ embedQuery: async () => vec(0, 1) });
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });
    addVector(chunkId("Comments", "tiktok"), vec(0, 1));
    addVector(chunkId("Create an ad group", "tiktok"), vec(1, 0));
    addVector(chunkId("Rate limits", "tiktok"), vec(1, 0));

    const results = await searchService.searchDocs("list comments owned video");

    assert.equal(results[0].heading, "Comments");
});

test("searchDocs gives a vector-only chunk the start of its content as snippet", async () => {
    const { ingest, searchService, addVector, chunkId, dal } = setup({ embedQuery: async () => vec(0, 1) });
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });
    addVector(chunkId("Rate limits", "tiktok"), vec(0, 1));
    addVector(chunkId("Comments", "tiktok"), vec(1, 0));

    // no keyword words in the query, so only the vector side finds a chunk:
    const results = await searchService.searchDocs('"*()');

    const content: string = dal.executeGet("select content from doc_chunks where id = ?", [chunkId("Rate limits", "tiktok")]).content;
    assert.equal(results[0].heading, "Rate limits");
    assert.equal(results[0].snippet, content);
    assert.ok(content.length < 300);
    assert.ok(!results[0].snippet.endsWith("…"));

    // a long chunk (400 characters) is cut to 300 and gets an ellipsis:
    ingest("long", { slug: "p3", title: "Long", blocks: [
        { type: "heading", level: 2, text: "Long section" },
        { type: "paragraph", text: "word ".repeat(80).trim() },
    ] });
    addVector(chunkId("Long section", "long"), vec(0, 1));
    const longResults = await searchService.searchDocs('"*()', "long");
    const longContent: string = dal.executeGet("select content from doc_chunks where id = ?", [chunkId("Long section", "long")]).content;
    assert.ok(longContent.length > 300);
    assert.equal(longResults[0].snippet, longContent.slice(0, 300) + "…");
    assert.equal(longResults[0].snippet.length, 301);
});

test("searchDocs rejects an unknown source with 404 before embedding", async () => {
    let calls = 0;
    const { ingest, searchService } = setup({ embedQuery: async () => { calls++; return vec(1); } });
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });
    ingest("other", { slug: "p2", title: "Other", blocks: otherBlocks });

    await assert.rejects(searchService.searchDocs("x", "nope"), (err: unknown) => {
        assert.ok(err instanceof ClientError);
        assert.equal(err.status, 404);
        assert.match(err.message, /Known sources: other, tiktok\./);
        return true;
    });
    assert.equal(calls, 0);
});

test("searchDocs rejects a blank query and bad limits", async () => {
    const { ingest, searchService } = setup();
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });

    await assert.rejects(searchService.searchDocs("  "), ClientError);
    await assert.rejects(searchService.searchDocs("ad", undefined, 0), ClientError);
    await assert.rejects(searchService.searchDocs("ad", undefined, 21), ClientError);
    await assert.rejects(searchService.searchDocs("ad", undefined, 1.5), ClientError);
});

test("searchDocs fails when the model fails instead of returning keyword results", async () => {
    const { ingest, searchService } = setup({ embedQuery: async () => { throw new Error("model down"); } });
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });

    await assert.rejects(searchService.searchDocs("optimization_goal"), /model down/);
});

test("searchDocs caps the results at the limit", async () => {
    const { ingest, searchService, addVector, chunkId } = setup();
    ingest("tiktok", { slug: "p1", title: "Ads", blocks: tiktokBlocks });
    addVector(chunkId("Create an ad group", "tiktok"), vec(1));
    addVector(chunkId("Rate limits", "tiktok"), vec(1));
    addVector(chunkId("Comments", "tiktok"), vec(1));

    const results = await searchService.searchDocs("ad", undefined, 1);

    assert.equal(results.length, 1);
});
