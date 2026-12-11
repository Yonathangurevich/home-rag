import { test } from "node:test";

import { appConfig } from "../../utils/app-config";
import { startApp } from "../../startup";
import { once } from "events";
import { AddressInfo } from "net";
import assert from "node:assert/strict";

// start the app on random port:
async function spawnApp() {
    const server = startApp.build().listen(0, appConfig.host);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    return {
        url: `http://${appConfig.host}:${port}`,
        port,
        close: () => {
            server.closeAllConnections();
            server.close();
        }
    };
}

// call tools/list and return the parsed JSON-RPC response (JSON or SSE):
async function listTools(url: string): Promise<any> {
    const response = await fetch(`${url}/mcp`, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${appConfig.mcpToken}`,
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const text = await response.text();

    // SSE responses carry the JSON after the "data: " line:
    if (response.headers.get("content-type")?.includes("text/event-stream")) {
        const dataLine = text.split("\n").find(line => line.startsWith("data: "));
        return JSON.parse(dataLine!.slice("data: ".length));
    }
    return JSON.parse(text);
}

test("tools/list returns all sixteen tools", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    const body = await listTools(app.url);
    const names = body.result.tools.map((tool: { name: string }) => tool.name).sort();
    assert.deepEqual(names, [
        "add_tag", "delete_entry", "get_doc_chunk", "get_doc_page", "get_entry", "get_version", "list_doc_pages",
        "list_doc_sources", "list_entries", "list_tags", "list_versions", "restore_version", "save_entry",
        "search_docs", "search_entries", "update_entry"
    ]);
});

test("delete_entry and list_entries declare their required inputs", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    const body = await listTools(app.url);
    const tools = body.result.tools as { name: string, inputSchema: { required?: string[] } }[];

    const del = tools.find(tool => tool.name === "delete_entry")!;
    assert.deepEqual(del.inputSchema.required, ["id"]);

    const list = tools.find(tool => tool.name === "list_entries")!;
    assert.deepEqual([...(list.inputSchema.required ?? [])], []);
});

test("versioning tools declare their required inputs", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    const body = await listTools(app.url);
    const tools = body.result.tools as { name: string, inputSchema: { required?: string[] } }[];

    const update = tools.find(tool => tool.name === "update_entry")!;
    assert.deepEqual(update.inputSchema.required, ["id"]);

    const versions = tools.find(tool => tool.name === "list_versions")!;
    assert.deepEqual(versions.inputSchema.required, ["id"]);

    const version = tools.find(tool => tool.name === "get_version")!;
    assert.deepEqual([...(version.inputSchema.required ?? [])].sort(), ["id", "version"]);

    const restore = tools.find(tool => tool.name === "restore_version")!;
    assert.deepEqual([...(restore.inputSchema.required ?? [])].sort(), ["id", "version"]);
});

test("docs tools declare their required inputs", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    const body = await listTools(app.url);
    const tools = body.result.tools as { name: string, inputSchema: { required?: string[] } }[];

    const search = tools.find(tool => tool.name === "search_docs")!;
    assert.deepEqual(search.inputSchema.required, ["query"]);

    const chunk = tools.find(tool => tool.name === "get_doc_chunk")!;
    assert.deepEqual(chunk.inputSchema.required, ["chunkId"]);

    const page = tools.find(tool => tool.name === "get_doc_page")!;
    assert.deepEqual([...(page.inputSchema.required ?? [])].sort(), ["slug", "source"]);

    const pages = tools.find(tool => tool.name === "list_doc_pages")!;
    assert.deepEqual(pages.inputSchema.required, ["source"]);
});

test("save_entry declares its required inputs", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    const body = await listTools(app.url);
    const tools = body.result.tools as { name: string, inputSchema: { required?: string[] } }[];

    const save = tools.find(tool => tool.name === "save_entry")!;
    assert.deepEqual([...(save.inputSchema.required ?? [])].sort(), ["content", "description", "tags", "title"]);

    const search = tools.find(tool => tool.name === "search_entries")!;
    assert.deepEqual(search.inputSchema.required, ["query"]);
});
