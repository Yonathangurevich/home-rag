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

test("tools/list returns all five tools", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    const body = await listTools(app.url);
    const names = body.result.tools.map((tool: { name: string }) => tool.name).sort();
    assert.deepEqual(names, ["add_tag", "get_entry", "list_tags", "save_entry", "search_entries"]);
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
