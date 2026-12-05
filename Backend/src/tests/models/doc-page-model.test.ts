import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DocPageModel } from "../../models/doc-page-model";
import { ClientError } from "../../models/client-error";

// The real page scraped from the TikTok docs site, copied unchanged.
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/download-exported-data.json"), "utf8"));

function makePage(fields: Record<string, unknown>): DocPageModel {
    return new DocPageModel({ ...fixture, ...fields });
}

test("DocPageModel should accept the real scraped page and drop the top-level text", () => {
    // The scraper sends a plain-text copy of the page; the server does not keep it.
    const page = makePage({});
    assert.doesNotThrow(() => page.validate());
    assert.equal("text" in page, false);
});

test("DocPageModel should reject a page with no blocks", () => {
    // A layout change on the docs site can produce an empty page.
    assert.throws(
        () => makePage({ blocks: [] }).validate(),
        (err: any) => err instanceof ClientError && err.message === "page has no blocks."
    );
});

test("DocPageModel should reject a blank title", () => {
    assert.throws(
        () => makePage({ title: "   " }).validate(),
        (err: any) => err instanceof ClientError && err.message === "title is required."
    );
});

test("DocPageModel should reject a non-http url", () => {
    assert.throws(
        () => makePage({ url: "ftp://example.com/x" }).validate(),
        (err: any) => err instanceof ClientError && err.message === "url must be an http(s) URL."
    );
});

test("DocPageModel should reject a heading block without a level", () => {
    // A heading block from the docs site that lost its level during scraping.
    const blocks = [{ type: "heading", text: "Comparing v1.2 and v1.3" }];
    assert.throws(
        () => makePage({ blocks }).validate(),
        (err: any) => err instanceof ClientError && err.message === "blocks[0]: heading needs a level from 1 to 6."
    );
});

test("DocPageModel should reject an unknown block type", () => {
    const blocks = [{ type: "image", text: "logo.png" }];
    assert.throws(
        () => makePage({ blocks }).validate(),
        (err: any) => err instanceof ClientError && err.message === "blocks[0]: unknown block type."
    );
});
