import { test } from "node:test";

import { appConfig } from "../../utils/app-config";
import { startApp } from "../../startup";
import { once } from "events";
import { AddressInfo } from "net";
import http from "node:http";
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

// build an MCP initialize request with a padding field of the given size:
function initializeBody(paddingLength: number): string {
    return JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" }, padding: "x".repeat(paddingLength) },
    });
}

test("POST /mcp accepts a 300 KB body", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    const response = await fetch(`${app.url}/mcp`, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${appConfig.mcpToken}`,
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
        body: initializeBody(300_000),
    });
    assert.equal(response.status, 200);
});

test("POST /mcp rejects a body over the limit with 413", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    const response = await fetch(`${app.url}/mcp`, {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${appConfig.mcpToken}`,
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
        body: initializeBody(5_000_000),
    });
    assert.equal(response.status, 413);
});

test("POST /mcp checks the token before reading the body", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    const response = await fetch(`${app.url}/mcp`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
        body: initializeBody(5_000_000),
    });
    assert.equal(response.status, 401);
});

test("foreign Host header is rejected with 403", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    // fetch cannot set the Host header, so use node:http:
    const status = await new Promise<number>((resolve, reject) => {
        const request = http.request({
            host: "127.0.0.1", port: app.port, path: "/health", method: "GET",
            headers: { Host: "evil.example.com" },
        }, (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
        });
        request.on("error", reject);
        request.end();
    });
    assert.equal(status, 403);
});

test("GET /health still answers 200", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    const response = await fetch(`${app.url}/health`);
    assert.equal(response.status, 200);
});
