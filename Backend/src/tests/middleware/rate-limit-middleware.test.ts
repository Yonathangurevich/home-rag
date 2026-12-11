import { test } from "node:test";

import { Request, Response } from "express";
import { once } from "events";
import { AddressInfo } from "net";
import assert from "node:assert/strict";
import { RateLimiter } from "../../middleware/rate-limit-middleware";
import { appConfig } from "../../utils/app-config";
import { startApp } from "../../startup";

// a fake response that records the status, headers and JSON body:
function fakeResponse() {
    const response = {
        statusCode: 200,
        headers: {} as Record<string, string>,
        body: undefined as unknown,
        status(code: number) {
            response.statusCode = code;
            return response;
        },
        setHeader(name: string, value: string) {
            response.headers[name] = value;
            return response;
        },
        json(body: unknown) {
            response.body = body;
            return response;
        },
    };
    return response;
}

// a fake request with a Cloudflare client address:
function fakeRequest(connectingIp?: string): Request {
    const headers: Record<string, string> = connectingIp ? { "cf-connecting-ip": connectingIp } : {};
    return { headers, ip: "10.0.0.1" } as unknown as Request;
}

// run one request through the middleware and report whether it passed:
function call(limiter: RateLimiter, request: Request) {
    const response = fakeResponse();
    let passed = false;
    limiter.middleware(request, response as unknown as Response, () => { passed = true; });
    return { passed, response };
}

// start the real app on a random port:
async function spawnApp() {
    const server = startApp.build().listen(0, appConfig.host);
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    return {
        url: `http://${appConfig.host}:${port}`,
        close: () => {
            server.closeAllConnections();
            server.close();
        }
    };
}

test("the first 3 requests pass and the 4th is 429 with Retry-After", () => {
    let now = 1_000_000;
    const limiter = new RateLimiter(3, 60000, () => now);

    for (let i = 0; i < 3; i++) {
        assert.equal(call(limiter, fakeRequest("203.0.113.1")).passed, true);
    }

    // 10 seconds into the window, 50 seconds are left:
    now += 10000;
    const blocked = call(limiter, fakeRequest("203.0.113.1"));
    assert.equal(blocked.passed, false);
    assert.equal(blocked.response.statusCode, 429);
    assert.equal(blocked.response.headers["Retry-After"], "50");
    assert.deepEqual(blocked.response.body, { error: "Too many requests, try again in 50 seconds." });
});

test("a caller is allowed again after the window has passed", () => {
    let now = 1_000_000;
    const limiter = new RateLimiter(3, 60000, () => now);

    for (let i = 0; i < 4; i++) {
        call(limiter, fakeRequest("203.0.113.1"));
    }
    assert.equal(call(limiter, fakeRequest("203.0.113.1")).passed, false);

    // the window ends 60 seconds after its first request:
    now += 60000;
    assert.equal(call(limiter, fakeRequest("203.0.113.1")).passed, true);
});

test("two different cf-connecting-ip values have separate counts", () => {
    const limiter = new RateLimiter(3, 60000, () => 1_000_000);

    for (let i = 0; i < 3; i++) {
        call(limiter, fakeRequest("203.0.113.1"));
    }
    assert.equal(call(limiter, fakeRequest("203.0.113.1")).passed, false);

    // another caller still has its own 3 requests:
    for (let i = 0; i < 3; i++) {
        assert.equal(call(limiter, fakeRequest("203.0.113.2")).passed, true);
    }
});

test("POST /mcp with a wrong key is still 401 behind the limiter", async (t) => {
    const app = await spawnApp();
    t.after(() => app.close());

    const response = await fetch(`${app.url}/mcp`, {
        method: "POST",
        headers: { "x-api-key": "wrong-key", "Content-Type": "application/json" },
        body: "{}",
    });
    assert.equal(response.status, 401);
});
