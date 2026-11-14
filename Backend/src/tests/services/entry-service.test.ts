import assert from "node:assert/strict";
import test from "node:test";
import { EmbeddingService } from "../../services/embedding-service";
import { EntryService } from "../../services/entry-service";
import { TagService } from "../../services/tag-service";
import { Dal } from "../../utils/dal";
import { ClientError } from "../../models/client-error";

function setup(embedDocument: EmbeddingService["embedDocument"] = async () => new Float32Array(768).fill(0.1)) {
    
    // new memory dal connection:
    const dal = new Dal(":memory:");
    
    // new service for tags:
    const tagService = new TagService(dal);
    
    // adding 'prompt' tag:
    tagService.addTag("prompt");
    
    // new entry service:
    const service = new EntryService(dal, tagService, { embedDocument });
    
    // count each table:
    const counts = () => ["entries", "entry_tags", "entry_versions", "entry_vectors"]
        .map(t => dal.executeGet(`select count(*) as c from ${t}`).c);
    
    // return dal, entryService and counts:
    return { dal, service, counts };
}

const input = { title: "T", description: "D", content: "    exact\ncontent  ", tags: ["prompt"] };

test("saveEntry saves an entry", async () => {
    
    // run the service:
    const { service } = setup();
    const entry = await service.saveEntry(input);
    
    // all checks:
    assert.doesNotThrow(() => entry);
    assert.equal(entry.current_version, 1);
    assert.deepEqual(entry.tags, [ 'prompt' ]);
    assert.equal(entry.deleted_at, null);
    assert.equal(entry.content, input.content);
});

test("saveEntry write to all four tables", async () => {
    const { service, counts } = setup();
    await service.saveEntry(input);
    assert.deepEqual(counts(), [1,1,1,1]);
});

test("saveEntry version 1 is full snapshot", async () => {
    const { dal, service } = setup();
    const entry = await service.saveEntry(input);
    const version = dal.executeGet("select * from entry_versions where entry_id = ?", [entry.id]);
    assert.equal(version.version, 1);
    assert.equal(version.content, input.content);
    assert.deepEqual(JSON.parse(version.tags_snapshot), ["prompt"]);
});

test("saveEntry embeds the clean tag names", async () => {
    let received: string[] = [];
    const { service } = setup(async (title, description, tags) => {
        received = tags;
        return new Float32Array(768).fill(0.1);
    });
    await service.saveEntry({ ...input, tags: [" prompt "]});
    assert.deepEqual(received, ["prompt"]);
});

test("saveEntry unknown tag", async () => {
    let calls = 0;
    const { service, counts } = setup(async () => {
        calls++;
        return new Float32Array(768).fill(0.1);
    });

    await assert.rejects(service.saveEntry({ ...input, tags: ["nope"] }), ClientError);

    assert.deepEqual(counts(), [0,0,0,0]);
    assert.equal(calls, 0);
});

test("saveEntry rejects blank title", async () => {
    const { service } = setup();
    await assert.rejects(service.saveEntry({ ...input, title: "" }), ClientError);
})

test("saveEntry model fails", async () => {
    const { service, counts } = setup(async () => {
        throw new Error("model down");
    });
    await assert.rejects(service.saveEntry(input));
    assert.deepEqual(counts(), [0,0,0,0]);
});

test("saveEntry rolls back when an insert fails", async () => {
    const { service, counts } = setup(async () => new Float32Array(3));
    await assert.rejects(service.saveEntry(input));
    assert.deepEqual(counts(), [0,0,0,0]);
});