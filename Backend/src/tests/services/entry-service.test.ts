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

// versioning (M9): the update and version rules from the PRD

const isNotFound = (err: any) => err instanceof ClientError && err.status === StatusCode.NotFound;
const isUnprocessable = (err: any) => err instanceof ClientError && err.status === StatusCode.UnprocessableContent;
const tricky = "  line1\r\n\tline2 \n\nשלום 🚀  \n";

test("updateEntry creates version 2 and keeps version 1 exactly", async () => {
    const { service, tagService } = setup();
    tagService.addTag("code-template");
    const saved = await service.saveEntry({ ...input, content: tricky });
    await service.updateEntry(saved.id, { title: "T2", description: "D2", content: "new content", tags: ["code-template"] });

    assert.equal(service.getEntry(saved.id).current_version, 2);

    const v1 = service.getVersion(saved.id, 1);
    assert.equal(v1.title, "T");
    assert.equal(v1.description, "D");
    assert.equal(v1.content, tricky);
    assert.deepEqual(v1.tags, ["prompt"]);

    const v2 = service.getVersion(saved.id, 2);
    assert.equal(v2.title, "T2");
    assert.equal(v2.description, "D2");
    assert.equal(v2.content, "new content");
    assert.deepEqual(v2.tags, ["code-template"]);

    assert.deepEqual(service.listVersions(saved.id).map(v => v.version), [2, 1]);
});

test("updateEntry partial update keeps the other fields and re-embeds", async () => {
    let received: { title: string, description: string, tags: string[] } | undefined;
    const { service } = setup(async (title, description, tags) => {
        received = { title, description, tags };
        return new Float32Array(768).fill(0.1);
    });
    const saved = await service.saveEntry(input);
    const updated = await service.updateEntry(saved.id, { description: "new D" });

    assert.equal(updated.title, input.title);
    assert.equal(updated.content, input.content);
    assert.deepEqual(updated.tags, ["prompt"]);
    assert.deepEqual(received, { title: input.title, description: "new D", tags: ["prompt"] });
});

test("updateEntry that changes nothing still creates version 2", async () => {
    const { service } = setup();
    const saved = await service.saveEntry(input);
    await service.updateEntry(saved.id, { title: input.title });

    assert.equal(service.getEntry(saved.id).current_version, 2);
    assert.deepEqual(service.listVersions(saved.id).map(v => v.version), [2, 1]);
});

test("updateEntry embedder throws: entry, tags, versions and vector unchanged", async () => {
    let fail = false;
    const { service, dal, counts } = setup(async () => {
        if (fail) throw new Error("model down");
        return new Float32Array(768).fill(0.1);
    });
    const saved = await service.saveEntry(input);
    const vectorBefore = Buffer.from(dal.executeGet("select embedding from entry_vectors where entry_id = ?", [saved.id]).embedding);
    const countsBefore = counts();

    fail = true;
    await assert.rejects(service.updateEntry(saved.id, { title: "X", tags: ["prompt"] }));

    assert.equal(service.getEntry(saved.id).title, input.title);
    assert.equal(service.getEntry(saved.id).current_version, 1);
    assert.deepEqual(service.listVersions(saved.id).map(v => v.version), [1]);
    assert.deepEqual(counts(), countsBefore);
    const vectorAfter = Buffer.from(dal.executeGet("select embedding from entry_vectors where entry_id = ?", [saved.id]).embedding);
    assert.ok(vectorBefore.equals(vectorAfter));
});

test("updateEntry write fails inside the transaction: nothing changes", async () => {
    let badVector = false;
    const { service, dal, tagService, counts } = setup(async () => {
        return badVector ? new Float32Array(3) : new Float32Array(768).fill(0.1);
    });
    tagService.addTag("code-template");
    const saved = await service.saveEntry(input);

    // the vector insert fails after the entries row was already updated:
    badVector = true;
    await assert.rejects(service.updateEntry(saved.id, { title: "X", description: "Y", content: "Z", tags: ["code-template"] }));

    const row = dal.executeGet("select title, description, content, current_version from entries where id = ?", [saved.id]);
    assert.deepEqual({ ...row }, { title: input.title, description: input.description, content: input.content, current_version: 1 });
    assert.equal(service.listVersions(saved.id).length, 1);
    assert.deepEqual(service.getEntry(saved.id).tags, ["prompt"]);
    assert.deepEqual(counts(), [1, 1, 1, 1]);
});

test("updateEntry replaces the vector: one row, search finds the new description", async () => {
    const byDescription: Record<string, Float32Array> = { old: vec(1,0), other: vec(1,1), new: vec(0,1) };
    const { service, dal } = setup(async (title, description) => byDescription[description], async () => vec(0,1));
    const a = await service.saveEntry({ ...input, title: "A", description: "old" });
    await service.saveEntry({ ...input, title: "B", description: "other" });

    await service.updateEntry(a.id, { description: "new" });
    await service.updateEntry(a.id, { title: "A2" });

    assert.equal(dal.executeGet("select count(*) as c from entry_vectors where entry_id = ?", [a.id]).c, 1);
    const results = await service.searchEntries("query", undefined, 1);
    assert.deepEqual(results.map(r => r.id), [a.id]);
});

test("updateEntry replaces the tags", async () => {
    const { service, dal, tagService } = setup();
    tagService.addTag("code-template");
    const saved = await service.saveEntry(input);
    await service.updateEntry(saved.id, { tags: ["code-template"] });

    assert.deepEqual(service.getEntry(saved.id).tags, ["code-template"]);
    const linked = dal.executeAll(
        "select t.name from entry_tags et join tags t on t.id = et.tag_id where et.entry_id = ?", [saved.id]
    ).map(r => r.name);
    assert.deepEqual(linked, ["code-template"]);
    assert.deepEqual(service.getVersion(saved.id, 2).tags, ["code-template"]);
});

test("updateEntry unknown tag is 422 and writes nothing", async () => {
    let calls = 0;
    const { service, counts } = setup(async () => {
        calls++;
        return new Float32Array(768).fill(0.1);
    });
    const saved = await service.saveEntry(input);
    calls = 0;

    await assert.rejects(service.updateEntry(saved.id, { tags: ["nope"] }), isUnprocessable);

    assert.equal(calls, 0);
    assert.deepEqual(counts(), [1, 1, 1, 1]);
    assert.equal(service.getEntry(saved.id).current_version, 1);
});

test("updateEntry with an empty patch is 422", async () => {
    const { service } = setup();
    const saved = await service.saveEntry(input);
    await assert.rejects(service.updateEntry(saved.id, {}), isUnprocessable);
    assert.equal(service.getEntry(saved.id).current_version, 1);
});

test("updateEntry, listVersions, getVersion and restoreVersion return 404 for unknown and deleted ids", async () => {
    const { service, dal } = setup();
    const saved = await service.saveEntry(input);
    dal.executeRun("update entries set deleted_at = datetime('now') where id = ?", [saved.id]);

    for (const id of [saved.id, "nope"]) {
        await assert.rejects(service.updateEntry(id, { title: "X" }), isNotFound);
        assert.throws(() => service.listVersions(id), isNotFound);
        assert.throws(() => service.getVersion(id, 1), isNotFound);
        await assert.rejects(service.restoreVersion(id, 1), isNotFound);
    }
});

test("getVersion: missing version is 404, version 0 and 1.5 are 422", async () => {
    const { service } = setup();
    const saved = await service.saveEntry(input);
    assert.throws(() => service.getVersion(saved.id, 5), isNotFound);
    assert.throws(() => service.getVersion(saved.id, 0), isUnprocessable);
    assert.throws(() => service.getVersion(saved.id, 1.5), isUnprocessable);
});

test("restoreVersion creates a new version with the old state and keeps the history", async () => {
    const { service, tagService } = setup();
    tagService.addTag("code-template");
    const saved = await service.saveEntry({ ...input, content: tricky });
    await service.updateEntry(saved.id, { title: "T2", description: "D2", content: "new content", tags: ["code-template"] });
    const v1 = service.getVersion(saved.id, 1);
    const v2 = service.getVersion(saved.id, 2);

    const restored = await service.restoreVersion(saved.id, 1);

    assert.equal(restored.current_version, 3);
    assert.equal(restored.title, v1.title);
    assert.equal(restored.description, v1.description);
    assert.equal(restored.content, v1.content);
    assert.deepEqual(restored.tags, v1.tags);
    assert.deepEqual(service.getVersion(saved.id, 1), v1);
    assert.deepEqual(service.getVersion(saved.id, 2), v2);
    assert.deepEqual(service.listVersions(saved.id).map(v => v.version), [3, 2, 1]);
});

// delete and list (M10): the soft delete rules from the PRD

test("deleteEntry hides the entry from search, list, get, update and versions", async () => {
    const vectors: Record<string, Float32Array> = { A: vec(1,0), B: vec(0,1) };
    const { service, tagService } = setup(async (title) => vectors[title], async () => vec(1,0));
    tagService.addTag("code-template");
    const a = await service.saveEntry({ ...input, title: "A", tags: ["prompt", "code-template"] });
    await service.saveEntry({ ...input, title: "B" });

    assert.deepEqual(service.deleteEntry(a.id), { id: a.id, deleted: true });

    // limit 1: A is the nearest vector to the query, so this only passes if its vector is really gone:
    assert.deepEqual((await service.searchEntries("query", undefined, 1)).map(r => r.title), ["B"]);
    assert.deepEqual(await service.searchEntries("query", "code-template"), []);
    assert.deepEqual(service.listEntries().map(e => e.title), ["B"]);
    assert.deepEqual(service.listEntries("code-template"), []);
    assert.throws(() => service.getEntry(a.id), isNotFound);
    await assert.rejects(service.updateEntry(a.id, { title: "X" }), isNotFound);
    assert.throws(() => service.listVersions(a.id), isNotFound);
    assert.throws(() => service.getVersion(a.id, 1), isNotFound);
    assert.throws(() => service.deleteEntry(a.id), isNotFound);
});

test("deleteEntry keeps the entry, tag and version rows and removes only the vector", async () => {
    const { service, dal, counts } = setup();
    const saved = await service.saveEntry(input);

    service.deleteEntry(saved.id);

    assert.deepEqual(counts(), [1, 1, 1, 0]);
    assert.notEqual(dal.executeGet("select deleted_at from entries where id = ?", [saved.id]).deleted_at, null);
});

test("deleteEntry unknown id is 404 and writes nothing", async () => {
    const { service, counts } = setup();
    await service.saveEntry(input);
    const before = counts();

    assert.throws(() => service.deleteEntry("nope"), isNotFound);

    assert.deepEqual(counts(), before);
});

test("listEntries returns live entries with tags and current_version", async () => {
    const { service, tagService } = setup();
    tagService.addTag("code-template");
    const a = await service.saveEntry({ ...input, title: "A", tags: ["prompt", "code-template"] });
    await service.saveEntry({ ...input, title: "B" });
    const c = await service.saveEntry({ ...input, title: "C" });
    await service.updateEntry(a.id, { description: "D2" });
    service.deleteEntry(c.id);

    const list = service.listEntries();
    assert.deepEqual(list.map(e => e.title).sort(), ["A", "B"]);
    const first = list.find(e => e.title === "A")!;
    assert.deepEqual(Object.keys(first).sort(), ["current_version", "description", "id", "tags", "title", "updated_at"]);
    assert.equal(first.current_version, 2);
    assert.equal(first.description, "D2");
    assert.deepEqual(first.tags, ["code-template", "prompt"]);
    assert.equal(list.find(e => e.title === "B")!.current_version, 1);
});

test("listEntries tag filter is exact", async () => {
    const { service, tagService } = setup();
    tagService.addTag("code-template");
    await service.saveEntry({ ...input, title: "A", tags: ["prompt", "code-template"] });
    await service.saveEntry({ ...input, title: "B" });

    assert.deepEqual(service.listEntries("code-template").map(e => e.title), ["A"]);
    assert.deepEqual(service.listEntries("code-template")[0].tags, ["code-template", "prompt"]);
    assert.deepEqual(service.listEntries("prompt").map(e => e.title).sort(), ["A", "B"]);
});

test("listEntries existing tag with no entries is [], unknown tag is 422", async () => {
    const { service, tagService } = setup();
    tagService.addTag("code-template");
    await service.saveEntry(input);

    assert.deepEqual(service.listEntries("code-template"), []);
    assert.throws(() => service.listEntries("nope"), isUnprocessable);
});

test("listEntries orders by updated_at, newest first", async () => {
    const { service, dal } = setup();
    const a = await service.saveEntry({ ...input, title: "A" });
    const b = await service.saveEntry({ ...input, title: "B" });
    dal.executeRun("update entries set updated_at = '2000-01-01 00:00:00' where id = ?", [a.id]);
    dal.executeRun("update entries set updated_at = '2000-01-02 00:00:00' where id = ?", [b.id]);
    assert.deepEqual(service.listEntries().map(e => e.title), ["B", "A"]);

    // updating A makes it the newest change, so it moves to the top:
    await service.updateEntry(a.id, { title: "A" });
    assert.deepEqual(service.listEntries().map(e => e.title), ["A", "B"]);
});