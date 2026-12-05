import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DocBlockModel, DocPageModel } from "../../models/doc-page-model";
import { docChunker } from "../../utils/doc-chunker";


function makePage(blocks: DocBlockModel[]): DocPageModel {
    return new DocPageModel({
        title: "Page",
        slug: "page",
        url: "https://example.com/page",
        scrapedAt: "2026-12-05T00:00:00.000Z",
        blocks
    } as DocPageModel);
}

test("each level-2 heading starts a new chunk", () => {

    const page = makePage([
        { type: "heading", level: 2, text: "A" },
        { type: "paragraph", text: "a1" },
        { type: "heading", level: 2, text: "B" },
        { type: "paragraph", text: "b1" }
    ]);

    const chunks = docChunker.chunkPage(page);

    assert.deepEqual(chunks.map(c => c.heading), ["A", "B"]);
    assert.deepEqual(chunks.map(c => c.content), ["a1", "b1"]);
    assert.deepEqual(chunks.map(c => c.ordinal), [0, 1]);

});

test("code stays with its section, fenced", () => {

    const page = makePage([
        { type: "heading", level: 2, text: "Request" },
        { type: "paragraph", text: "Send this:" },
        { type: "code", language: "json", text: '{"a":1}' }
    ]);

    const chunks = docChunker.chunkPage(page);

    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].content, "Send this:\n\n```json\n{\"a\":1}\n```");

});

test("a level-3 heading stays inside the section as markdown", () => {

    const page = makePage([
        { type: "heading", level: 2, text: "A" },
        { type: "heading", level: 3, text: "Sub" },
        { type: "paragraph", text: "x" }
    ]);

    const chunks = docChunker.chunkPage(page);

    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].content, "### Sub\n\nx");

});

test("empty sections are dropped and ordinals stay sequential", () => {

    const page = makePage([
        { type: "heading", level: 1, text: "Title" },
        { type: "heading", level: 2, text: "A" },
        { type: "paragraph", text: "a1" },
        { type: "heading", level: 2, text: "Empty" },
        { type: "heading", level: 2, text: "B" },
        { type: "paragraph", text: "b1" }
    ]);

    const chunks = docChunker.chunkPage(page);

    assert.deepEqual(chunks.map(c => c.heading), ["A", "B"]);
    assert.deepEqual(chunks.map(c => c.ordinal), [0, 1]);

});

test("a page with no headings is one chunk under the page title", () => {

    const page = makePage([
        { type: "paragraph", text: "x" },
        { type: "paragraph", text: "y" }
    ]);

    assert.deepEqual(docChunker.chunkPage(page), [
        { ordinal: 0, heading: "Page", content: "x\n\ny" }
    ]);

});

test("text before the first heading goes under the page title", () => {

    const page = makePage([
        { type: "paragraph", text: "intro" },
        { type: "heading", level: 2, text: "A" },
        { type: "paragraph", text: "a1" }
    ]);

    const chunks = docChunker.chunkPage(page);

    assert.deepEqual(chunks.map(c => c.heading), ["Page", "A"]);

});

test("the real fixture page chunks every block", () => {

    const raw = readFileSync(join(__dirname, "../fixtures/download-exported-data.json"), "utf8");
    const page = new DocPageModel(JSON.parse(raw) as DocPageModel);

    const chunks = docChunker.chunkPage(page);

    for (const chunk of chunks) {
        assert.ok(chunk.heading.trim() !== "", "chunk heading should not be blank");
        assert.ok(chunk.content.trim() !== "", "chunk content should not be blank");
    }

    // section headings (level <= 2) become chunk headings; every other block's text is in some chunk's content:
    const headings = new Set(chunks.map(c => c.heading));
    for (const block of page.blocks) {
        if (block.type === "heading" && block.level! <= 2) {
            assert.ok(headings.has(block.text.trim()), `missing chunk for heading "${block.text}"`);
        } else {
            assert.ok(chunks.some(c => c.content.includes(block.text)), `missing text "${block.text.slice(0, 60)}"`);
        }
    }

});
