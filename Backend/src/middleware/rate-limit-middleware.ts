import { Request, Response, NextFunction } from "express";
import { appConfig } from "../utils/app-config";

// one fixed window per client key:
type Window = {
    count: number;
    resetAt: number;
};

export class RateLimiter {

    private readonly limit: number;
    private readonly windowMs: number;
    private readonly now: () => number;

    // key -> current window; expired windows are swept so the map cannot grow forever:
    private readonly windows = new Map<string, Window>();

    // sweep expired windows only when the map is this big:
    private readonly sweepAbove = 1000;

    public constructor(limit: number, windowMs: number, now: () => number = Date.now) {
        this.limit = limit;
        this.windowMs = windowMs;
        this.now = now;
    }

    // passed unbound to express routes, so an arrow property keeps `this`:
    public middleware = (request: Request, response: Response, next: NextFunction): void => {

        // the time now, and the window for this caller:
        const time = this.now();
        const key = this.clientKey(request);

        // drop expired windows when the map is big:
        if (this.windows.size > this.sweepAbove) {
            this.sweep(time);
        }

        // start a new window when there is none or the old one ended:
        let window = this.windows.get(key);
        if (!window || window.resetAt <= time) {
            window = { count: 0, resetAt: time + this.windowMs };
            this.windows.set(key, window);
        }

        // count this request:
        window.count++;

        // over the limit: 429 with the seconds left in the window:
        if (window.count > this.limit) {
            const retryAfter = Math.max(1, Math.ceil((window.resetAt - time) / 1000));
            response.setHeader("Retry-After", String(retryAfter));
            response.status(429).json({ error: `Too many requests, try again in ${retryAfter} seconds.` });
            return;
        }

        next();
    };

    // Cloudflare sets cf-connecting-ip to the real caller behind the tunnel, else use the socket address:
    private clientKey(request: Request): string {
        const connectingIp = request.headers["cf-connecting-ip"];
        if (typeof connectingIp === "string" && connectingIp !== "") {
            return connectingIp;
        }
        return request.ip || "unknown";
    }

    // remove every window that has already ended:
    private sweep(time: number): void {
        for (const [key, window] of this.windows) {
            if (window.resetAt <= time) {
                this.windows.delete(key);
            }
        }
    }

}

// the MCP endpoint's limit (see appConfig.mcpRateLimit):
export const mcpRateLimiter = new RateLimiter(appConfig.mcpRateLimit, appConfig.mcpRateWindowMs);
