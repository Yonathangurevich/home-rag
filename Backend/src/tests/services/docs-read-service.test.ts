import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ClientError } from "../../models/client-error";
import { DocPageModel } from "../../models/doc-page-model";
import { StatusCode } from "../../models/enums";
import { DocsIngestService } from "../../services/docs-ingest-service";
import { DocsReadService } from "../../services/docs-read-service";
import { appConfig } from "../../utils/app-config";
import { docChunker } from "../../utils/doc-chunker";
import { Dal } from "../../utils/dal";

function setup() {

    // new memory dal connection:
    const dal = new Dal(":memory:");

    // ingest service to write the pages, read service under test:
    const ingestService = new DocsIngestService(dal, docChunker);
    const readService = new DocsReadService(dal);

    // ingest pages into a source:
    const ingest = (sourceName: string, pages: Partial<DocPageModel>[]) => {
        ingestService.ingestBatch(sourceName, pages.map(page => ({
            url: `https://example.com/${page.slug}`,
            scrapedAt: "2026-12-05T00:00:00.000Z",
            ...page,
        })));
    };

    // look up a chunk id by heading and source name:
    const chunkId = (heading: string, sourceName: string): number => dal.executeGet(
        "select c.id as id from doc_chunks c join doc_pages p on p.id = c.page_id join doc_sources s on s.id = p.source_id where c.heading = ? and s.name = ?",
        [heading, sourceName]
    ).id;

    return { dal, readService, ingest, chunkId };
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

// the real long page, read from the fixture like the chunker test does:
function loadFixturePage(): DocPageModel {
    const raw = readFileSync(join(__dirname, "../fixtures/location-ids.json"), "utf8");
    return new DocPageModel(JSON.parse(raw) as DocPageModel);
}

test("getChunk returns the chunk with its page and source", () => {
    const { ingest, readService, chunkId } = setup();
    ingest("tiktok", [{ slug: "p1", title: "Ads", blocks: tiktokBlocks }]);

    const chunk = readService.getChunk(chunkId("Rate limits", "tiktok"));

    assert.equal(chunk.chunkId, chunkId("Rate limits", "tiktok"));
    assert.equal(chunk.heading, "Rate limits");
    assert.equal(chunk.content, "QPS and QPM limits per app");
    assert.equal(chunk.pageTitle, "Ads");
    assert.equal(chunk.url, "https://example.com/p1");
    assert.equal(chunk.source, "tiktok");
});

test("getChunk on an unknown id is a 404", () => {
    const { readService } = setup();

    assert.throws(() => readService.getChunk(999), (err: unknown) => {
        assert.ok(err instanceof ClientError);
        assert.equal(err.status, StatusCode.NotFound);
        assert.equal(err.message, "chunk 999 not found.");
        return true;
    });
});

test("a long page is read in parts with nothing lost", () => {
    const { ingest, readService } = setup();
    const page = loadFixturePage();
    ingest("tiktok", [page]);

    const max = appConfig.docResponseMaxChars;
    const contents: string[] = [];
    let parts = 0;
    let cursor: number | null = 0;

    // follow nextCursor until the last part:
    while (cursor !== null) {
        const part = readService.getPage("tiktok", "location-ids", cursor);
        const total = part.chunks.reduce((sum, c) => sum + c.content.length, 0);
        assert.ok(total <= max, `part ${parts} is ${total} characters, over ${max}`);

        contents.push(...part.chunks.map(c => c.content));
        parts++;
        cursor = part.nextCursor;
    }

    assert.ok(parts > 1, "a long page should take more than one part");
    assert.deepEqual(contents, docChunker.chunkPage(page).map(c => c.content));
});

test("getPage rejects an unknown source, an unknown slug and a bad cursor", () => {
    const { ingest, readService } = setup();
    ingest("tiktok", [{ slug: "p1", title: "Ads", blocks: tiktokBlocks }]);
    ingest("other", [{ slug: "p2", title: "Other", blocks: tiktokBlocks }]);

    assert.throws(() => readService.getPage("nope", "p1"), (err: unknown) => {
        assert.ok(err instanceof ClientError);
        assert.equal(err.status, StatusCode.NotFound);
        assert.match(err.message, /Known sources: other, tiktok\./);
        return true;
    });

    assert.throws(() => readService.getPage("tiktok", "missing"), (err: unknown) => {
        assert.ok(err instanceof ClientError);
        assert.equal(err.status, StatusCode.NotFound);
        assert.equal(err.message, 'page "missing" not found in source "tiktok".');
        return true;
    });

    assert.throws(() => readService.getPage("tiktok", "p1", -1), (err: unknown) => {
        assert.ok(err instanceof ClientError);
        assert.equal(err.status, StatusCode.UnprocessableContent);
        return true;
    });

    assert.throws(() => readService.getPage("tiktok", "p1", 1.5), (err: unknown) => {
        assert.ok(err instanceof ClientError);
        assert.equal(err.status, StatusCode.UnprocessableContent);
        return true;
    });
});

test("listSources counts pages, chunks and pending embeddings", () => {
    const { dal, ingest, readService, chunkId } = setup();
    ingest("tiktok", [{ slug: "p1", title: "Ads", blocks: tiktokBlocks.slice(0, 4) }]);

    // one of the two chunks has its vector stored:
    dal.executeRun("update doc_chunks set embedded = 1 where id = ?", [chunkId("Create an ad group", "tiktok")]);

    assert.deepEqual(readService.listSources(), [
        { name: "tiktok", pages: 1, chunks: 2, pendingEmbeddings: 1 },
    ]);
});

test("listPages filters by prefix and pages with a cursor", () => {
    const { ingest, readService } = setup();
    const blocks: DocPageModel["blocks"] = [{ type: "paragraph", text: "text" }];

    // "_" must not act as a wildcard, so "adxgroup-c" is left out:
    ingest("tiktok", [
        { slug: "ad_group-a", title: "A", blocks },
        { slug: "ad_group-b", title: "B", blocks },
        { slug: "adxgroup-c", title: "C", blocks },
    ]);

    assert.deepEqual(readService.listPages("tiktok", "ad_group"), {
        pages: [{ slug: "ad_group-a", title: "A" }, { slug: "ad_group-b", title: "B" }],
        nextCursor: null,
    });

    // 201 pages, ingested 50 at a time (ingestBatch takes at most 50):
    const many: Partial<DocPageModel>[] = [];
    for (let i = 0; i < appConfig.docListPageSize + 1; i++) {
        many.push({ slug: `page-${String(i).padStart(3, "0")}`, title: `Page ${i}`, blocks });
    }
    for (let i = 0; i < many.length; i += 50) {
        ingest("many", many.slice(i, i + 50));
    }

    // the first call is full and says there is more:
    const first = readService.listPages("many");
    assert.equal(first.pages.length, appConfig.docListPageSize);
    assert.equal(first.pages[0].slug, "page-000");
    assert.ok(first.nextCursor !== null);

    // the second call gets the last page and no next cursor:
    const second = readService.listPages("many", undefined, first.nextCursor!);
    assert.deepEqual(second.pages, [{ slug: `page-${appConfig.docListPageSize}`, title: `Page ${appConfig.docListPageSize}` }]);
    assert.equal(second.nextCursor, null);
});
