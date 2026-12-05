import { test } from "node:test";

import express from "express";
import { once } from "events";
import { AddressInfo } from "net";
import assert from "node:assert/strict";
import { DocsController } from "../../controllers/docs-controller";
import { DocsIngestService } from "../../services/docs-ingest-service";
import { startApp } from "../../startup";
import { docChunker } from "../../utils/doc-chunker";
import { Dal } from "../../utils/dal";
import { appConfig } from "../../utils/app-config";

// start only the docs controller on its own dal (never the real data/rag.db):
async function spawnDocsApp() {
    const dal = new Dal(":memory:");
    const controller = new DocsController(new DocsIngestService(dal, docChunker));
    const app = express();
    app.use(controller.route);
    const server = app.listen(0, appConfig.host);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    return {
        url: `http://${appConfig.host}:${port}`,
        dal,
        close: () => {
            server.closeAllConnections();
            server.close();
        }
    };
}

// send a JSON body with the given headers:
function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
    });
}

// a valid page:
function validPage(fields: Record<string, unknown> = {}) {
    return {
        title: "Page",
        slug: "page",
        url: "https://example.com/page",
        scrapedAt: "2026-12-05T00:00:00.000Z",
        blocks: [
            { type: "heading", level: 2, text: "A" },
            { type: "paragraph", text: "alpha text" },
        ],
        ...fields,
    };
}

test("POST /api/docs/pages without a key is 401", async (t) => {
    const app = await spawnDocsApp();
    t.after(() => app.close());

    const response = await post(`${app.url}/api/docs/pages`, { source: "tiktok", pages: [validPage()] });
    assert.equal(response.status, 401);
});

test("POST /api/docs/pages with the MCP key is 401", async (t) => {
    const app = await spawnDocsApp();
    t.after(() => app.close());

    const response = await post(`${app.url}/api/docs/pages`, { source: "tiktok", pages: [validPage()] }, {
        "Authorization": `Bearer ${appConfig.mcpToken}`,
    });
    assert.equal(response.status, 401);
});

test("POST /api/docs/pages with the ingest key inserts the good pages and rejects the bad one", async (t) => {
    const app = await spawnDocsApp();
    t.after(() => app.close());

    const response = await post(`${app.url}/api/docs/pages`, {
        source: "tiktok",
        pages: [validPage(), validPage({ slug: "bad", blocks: [] })],
    }, { "X-API-KEY": appConfig.ingestToken });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        inserted: 1,
        updated: 0,
        unchanged: 0,
        rejected: [{ slug: "bad", reason: "page has no blocks." }],
    });
    assert.equal(app.dal.executeGet("select count(*) as c from doc_pages").c, 1);
});

test("POST /api/docs/pages accepts a 5 MB body", async (t) => {
    const app = await spawnDocsApp();
    t.after(() => app.close());

    const bigPage = validPage({
        blocks: [
            { type: "heading", level: 2, text: "A" },
            { type: "paragraph", text: "x ".repeat(2.5 * 1024 * 1024) },
        ],
    });
    const response = await post(`${app.url}/api/docs/pages`, { source: "tiktok", pages: [bigPage] }, {
        "X-API-KEY": appConfig.ingestToken,
    });

    assert.equal(response.status, 200);
    assert.equal((await response.json()).inserted, 1);
});

test("POST /api/docs/pages with 51 pages is 422", async (t) => {
    const app = await spawnDocsApp();
    t.after(() => app.close());

    const pages = Array.from({ length: appConfig.ingestMaxPages + 1 }, (_, i) => validPage({ slug: `p${i}` }));
    const response = await post(`${app.url}/api/docs/pages`, { source: "tiktok", pages }, {
        "X-API-KEY": appConfig.ingestToken,
    });

    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { error: "pages must be an array of 1 to 50 pages." });
});

test("GET /api/docs/status shows the source after an insert", async (t) => {
    const app = await spawnDocsApp();
    t.after(() => app.close());

    await post(`${app.url}/api/docs/pages`, { source: "tiktok", pages: [validPage()] }, {
        "X-API-KEY": appConfig.ingestToken,
    });

    const response = await fetch(`${app.url}/api/docs/status`, {
        headers: { "Authorization": `Bearer ${appConfig.ingestToken}` },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    const tiktok = body.sources.find((s: { name: string }) => s.name === "tiktok");
    assert.equal(tiktok.pages, 1);
});

test("the real app has POST /api/docs/pages (401 without a key, not 404)", async (t) => {
    const server = startApp.build().listen(0, appConfig.host);
    await once(server, "listening");
    t.after(() => {
        server.closeAllConnections();
        server.close();
    });
    const port = (server.address() as AddressInfo).port;

    // no key is sent, so nothing reaches the real database:
    const response = await post(`http://${appConfig.host}:${port}/api/docs/pages`, { source: "tiktok", pages: [] });
    assert.equal(response.status, 401);
});
