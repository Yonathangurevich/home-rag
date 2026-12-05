import assert from "node:assert/strict";
import test from "node:test";
import { DocPageModel } from "../../models/doc-page-model";
import { DocsEmbedWorker } from "../../services/docs-embed-worker";
import { DocsIngestService } from "../../services/docs-ingest-service";
import { docChunker } from "../../utils/doc-chunker";
import { Dal } from "../../utils/dal";

function setup(embedChunk: (pageTitle: string, heading: string, content: string) => Promise<Float32Array> = async () => new Float32Array(768).fill(0.1)) {

    // new memory dal connection:
    const dal = new Dal(":memory:");

    // ingest service and the worker under test:
    const ingestService = new DocsIngestService(dal, docChunker);
    const worker = new DocsEmbedWorker(dal, { embedChunk });

    // ingest one page with the given blocks (default: two sections, two chunks):
    const ingest = (blocks: DocPageModel["blocks"] = [
        { type: "heading", level: 2, text: "A" },
        { type: "paragraph", text: "alpha text" },
        { type: "heading", level: 2, text: "B" },
        { type: "paragraph", text: "beta text" },
    ]) => {
        const page = new DocPageModel({
            title: "Page",
            slug: "page",
            url: "https://example.com/page",
            scrapedAt: "2026-12-05T00:00:00.000Z",
            blocks,
        } as DocPageModel);
        return ingestService.ingestBatch("test", [page]);
    };

    // count the stored vectors:
    const vectors = () => dal.executeGet("select count(*) as c from doc_chunk_vectors").c;

    return { dal, worker, ingest, vectors };
}

test("processNext embeds one queued chunk", async () => {
    const calls: unknown[][] = [];
    const { dal, worker, ingest, vectors } = setup(async (...args) => {
        calls.push(args);
        return new Float32Array(768).fill(0.1);
    });
    ingest();

    assert.equal(await worker.processNext(), true);
    assert.equal(vectors(), 1);
    assert.equal(dal.executeGet("select embedded from doc_chunks where heading = 'A'").embedded, 1);
    assert.equal(dal.executeGet("select embedded from doc_chunks where heading = 'B'").embedded, 0);
    assert.equal(worker.pendingCount(), 1);
    assert.deepEqual(calls, [["Page", "A", "alpha text"]]);
});

test("the worker drains the queue and then reports it is empty", async () => {
    const { worker, ingest, vectors } = setup();
    ingest();

    assert.equal(await worker.processNext(), true);
    assert.equal(await worker.processNext(), true);
    assert.equal(vectors(), 2);
    assert.equal(worker.pendingCount(), 0);

    assert.equal(await worker.processNext(), false);
});

test("a new worker continues where the old one stopped", async () => {
    const { dal, worker: worker1, ingest, vectors } = setup();
    ingest();

    assert.equal(await worker1.processNext(), true);

    // restart: a new worker on the same database:
    const worker2 = new DocsEmbedWorker(dal, { embedChunk: async () => new Float32Array(768).fill(0.1) });
    assert.equal(await worker2.processNext(), true);
    assert.equal(vectors(), 2);
});

test("a chunk replaced during embedding gets no vector", async () => {
    let calls = 0;
    let ingestAgain: () => unknown = () => undefined;
    const { worker, ingest, vectors } = setup(async () => {

        // on the first call only, the page is re-sent with a changed text while the chunk is embedded:
        calls++;
        if (calls === 1) {
            ingestAgain();
        }
        return new Float32Array(768).fill(0.1);
    });
    ingest();
    ingestAgain = () => ingest([
        { type: "heading", level: 2, text: "A" },
        { type: "paragraph", text: "changed text" },
    ]);

    assert.equal(await worker.processNext(), true);
    assert.equal(vectors(), 0);
    assert.equal(worker.pendingCount(), 1);
});

test("a failing embed writes nothing", async () => {
    const { worker, ingest, vectors } = setup(async () => {
        throw new Error("model down");
    });
    ingest();

    await assert.rejects(worker.processNext(), /model down/);
    assert.equal(vectors(), 0);
    assert.equal(worker.pendingCount(), 2);
});

// poll until the check passes, throw on timeout:
async function waitUntil(check: () => boolean, timeoutMs = 2000): Promise<void> {
    const end = Date.now() + timeoutMs;
    while (!check()) {
        if (Date.now() > end) {
            throw new Error("waitUntil timed out");
        }
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

test("the loop embeds every queued chunk", async (t) => {
    const { worker, ingest, vectors } = setup();
    ingest([
        { type: "heading", level: 2, text: "A" },
        { type: "paragraph", text: "alpha text" },
        { type: "heading", level: 2, text: "B" },
        { type: "paragraph", text: "beta text" },
        { type: "heading", level: 2, text: "C" },
        { type: "paragraph", text: "gamma text" },
    ]);
    t.after(() => worker.stop());

    worker.start(10, 10);
    await waitUntil(() => worker.pendingCount() === 0);
    await worker.stop();

    assert.equal(vectors(), 3);
});

test("a failing embed never stops the loop", async (t) => {
    let calls = 0;
    const { worker, ingest, vectors } = setup(async () => {
        calls++;
        if (calls <= 2) {
            throw new Error("model down");
        }
        return new Float32Array(768).fill(0.1);
    });
    ingest();
    t.after(() => worker.stop());

    // silence the expected error log:
    const consoleError = console.error;
    console.error = () => undefined;
    try {
        worker.start(10, 10);
        await waitUntil(() => worker.pendingCount() === 0);
    }
    finally {
        console.error = consoleError;
        await worker.stop();
    }

    assert.equal(vectors(), 2);
    assert.ok(calls >= 4);
});

test("start twice runs one loop", async (t) => {
    let active = 0;
    let maxActive = 0;
    const { worker, ingest, vectors } = setup(async () => {

        // count the calls running at the same time:
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise(resolve => setTimeout(resolve, 5));
        active--;
        return new Float32Array(768).fill(0.1);
    });
    ingest();
    t.after(() => worker.stop());

    worker.start(10, 10);
    worker.start(10, 10);
    await waitUntil(() => worker.pendingCount() === 0);
    await worker.stop();

    assert.equal(vectors(), 2);
    assert.equal(maxActive, 1);
});
