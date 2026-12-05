import crypto from "crypto";

class Cyber {

    // reads the key from "Authorization: Bearer <key>", else from "X-API-KEY: <key>":
    public getKey(authorization: string | undefined, apiKey: string | string[] | undefined): string | undefined {

        if (authorization && authorization.startsWith("Bearer ")) {
            return authorization.slice("Bearer ".length);
        }

        if (typeof apiKey === "string") {
            return apiKey;
        }

        return undefined;
    }

    // timing-safe compare; an empty expected key (not configured) never matches:
    public isValidKey(key: string | undefined, expected: string): boolean {

        if (!expected || !key) {
            return false;
        }

        const keyBuffer = Buffer.from(key, 'utf-8');
        const expectedBuffer = Buffer.from(expected, 'utf-8');

        if (keyBuffer.length !== expectedBuffer.length) {
            return false;
        }

        return crypto.timingSafeEqual(keyBuffer, expectedBuffer);
    }

}

export const cyber = new Cyber();
