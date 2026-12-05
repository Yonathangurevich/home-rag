import assert from "node:assert/strict";
import test from "node:test";
import { EmbeddingService } from "../../services/embedding-service";
import { EntryService } from "../../services/entry-service";
import { TagService } from "../../services/tag-service";
import { Dal } from "../../utils/dal";
import { ClientError } from "../../models/client-error";
import { StatusCode } from "../../models/enums";

function vec(...values: number[]): Float32Array {
    const v = new Float32Array(768);
    v.set(values);
    return v;
}

function setup(
    embedDocument: EmbeddingService["embedDocument"] = async () => new Float32Array(768).fill(0.1),
    embedQuery: EmbeddingService["embedQuery"] = async () => vec(1)
) {
    
    // new memory dal connection:
    const dal = new Dal(":memory:");
    
    // new service for tags:
    const tagService = new TagService(dal);
    
    // adding 'prompt' tag:
    tagService.addTag("prompt");
    
    // new entry service:
    const service = new EntryService(dal, tagService, { embedDocument, embedQuery });
    
    // count each table:
    const counts = () => ["entries", "entry_tags", "entry_versions", "entry_vectors"]
        .map(t => dal.executeGet(`select count(*) as c from ${t}`).c);
    
    // return dal, entryService and counts:
    return { dal, service, counts, tagService };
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

test("getEntry round trip tricky content", async () => {
    const { service } = setup();
    const content = " line1\r\n\tline2 \n\nשלום 🚀 \n";
    const saved = await service.saveEntry({...input, content });
    assert.equal(service.getEntry(saved.id).content, content);
});

test("getEntry unknown id 404", async () => {
    const { service } = setup();
    assert.throws(() => service.getEntry("nope"),
        (err: any) => err instanceof ClientError && err.status === StatusCode.NotFound
    );
});

test("getEntry deleted id will return 404", async () => {
    const { service, dal } = setup();
    const entry = await service.saveEntry(input);
    dal.executeRun("update entries set deleted_at = datetime('now') where id = ?", [entry.id]);
    assert.throws(() => service.getEntry(entry.id),
        (err: any) => err instanceof ClientError && err.status === StatusCode.NotFound
    );
});

test("getEntry returns all tags, sorted", async () => {
    const { service, tagService } = setup();
    tagService.addTag("code-template");
    const saved = await service.saveEntry({...input, tags: ["prompt", "code-template"]});    
    assert.deepEqual(service.getEntry(saved.id).tags, ["code-template", "prompt"]);
});

test("searchEntries orders results by similarity", async () => {
    const vectors: Record<string, Float32Array> = { A: vec(1,0), B: vec(0,1), C: vec(1,1) };
    const { service } = setup(async (title) => vectors[title], async () => vec(0,1));
    for (const title of ["A", "B", "C"]) {
        await service.saveEntry({ ...input, title });
    }
    const results = await service.searchEntries("query");
    assert.deepEqual(results.map(r => r.title), ["B", "C", "A"]);
    assert.ok(Math.abs(results[0].score - 1) < 1e-5);
    assert.ok(Math.abs(results[2].score - 0) < 1e-5);
    assert.ok(results[0].score > results[1].score && results[1].score > results[2].score);
});

test("searchEntries returns id, title, description, tags and score only", async () => {
    const vectors: Record<string, Float32Array> = { A: vec(1,0), B: vec(0,1), C: vec(1,1) };
    const { service } = setup(async (title) => vectors[title], async () => vec(0,1));
    await service.saveEntry({ ...input, title: "A" });
    const [result] = await service.searchEntries("query");
    assert.deepEqual(Object.keys(result).sort(), ["description", "id", "score", "tags", "title"]);
    assert.deepEqual(result.tags, ["prompt"]);
    assert.equal(result.description, input.description);
});

test("searchEntries respects limit", async () => {
    const vectors: Record<string, Float32Array> = { A: vec(1,0), B: vec(0,1), C: vec(1,1) };
    const { service } = setup(async (title) => vectors[title], async () => vec(0,1));
    for (const title of ["A", "B", "C"]) {
        await service.saveEntry({ ...input, title });
    }
    const results = await service.searchEntries("query", undefined, 2);
    assert.deepEqual(results.map(r => r.title), ["B", "C"]);
});

test("searchEntries tag filter is exact", async () => {
    const vectors: Record<string, Float32Array> = { A: vec(1,0), B: vec(0,1), C: vec(1,1) };
    const { service, tagService } = setup(async (title) => vectors[title], async () => vec(0,1));
    tagService.addTag("code-template");
    await service.saveEntry({ ...input, title: "A", tags: ["prompt", "code-template"] });
    await service.saveEntry({ ...input, title: "B" });
    await service.saveEntry({ ...input, title: "C" });
    // limit 1: A is the least similar, so this only passes if the tag filter runs inside the KNN (AD-6):
    const results = await service.searchEntries("query", "code-template", 1);
    assert.deepEqual(results.map(r => r.title), ["A"]);
});

test("searchEntries existing tag with no entries returns empty array", async () => {
    const { service, tagService } = setup();
    tagService.addTag("code-template");
    await service.saveEntry(input);
    assert.deepEqual(await service.searchEntries("query", "code-template"), []);
});

test("searchEntries unknown tag throws ClientError", async () => {
    const { service } = setup();
    await assert.rejects(service.searchEntries("query", "nope"), ClientError);
});

test("searchEntries blank query throws before embedding", async () => {
    let calls = 0;
    const { service } = setup(undefined, async () => {
        calls++;
        return vec(0,1);
    });
    await assert.rejects(service.searchEntries("   "), ClientError);
    assert.equal(calls, 0);
});

test("searchEntries invalid limit throws ClientError", async () => {
    const { service } = setup();
    for (const limit of [0, 21, 1.5]) {
        await assert.rejects(service.searchEntries("query", undefined, limit), ClientError);
    }
});

test("searchEntries does not return deleted entries", async () => {
    const vectors: Record<string, Float32Array> = { A: vec(1,0), B: vec(0,1), C: vec(1,1) };
    const { service, dal } = setup(async (title) => vectors[title], async () => vec(0,1));
    let deletedId = "";
    for (const title of ["A", "B", "C"]) {
        const saved = await service.saveEntry({ ...input, title });
        if (title === "B") deletedId = saved.id;
    }
    dal.executeRun("update entries set deleted_at = datetime('now') where id = ?", [deletedId]);
    const results = await service.searchEntries("query");
    assert.ok(!results.some(r => r.id === deletedId));
    assert.deepEqual(results.map(r => r.title), ["C", "A"]);
});