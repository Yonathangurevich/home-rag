import { test } from "node:test";
import assert from "node:assert/strict";
import { Dal } from "../../utils/dal";
import { buildFtsQuery } from "../../utils/fts-query";

// a dal with three indexed chunks in the fts table:
function ftsTable(): Dal {

    const dal = new Dal(":memory:");
    const rows: [number, string, string][] = [
        [1, "Create an ad group", "POST /open_api/v1.3/adgroup/create/ sets optimization_goal and bid_type"],
        [2, "Rate limits", "QPS and QPM limits per app"],
        [3, "Comments", "List comments on an owned video"],
    ];
    for (const [rowid, heading, content] of rows) {
        dal.executeRun("insert into doc_chunks_fts(rowid, heading, content) values (?, ?, ?)", [rowid, heading, content]);
    }
    return dal;

}

// build the query and run it against the table, the same way the search will:
function run(dal: Dal, text: string): number[] {

    const query = buildFtsQuery(text);
    if (query === null) {
        return [];
    }
    return dal.executeAll("select rowid from doc_chunks_fts where doc_chunks_fts match ? order by bm25(doc_chunks_fts)", [query])
        .map(r => Number(r.rowid));

}

test("buildFtsQuery turns a question into quoted OR words", () => {
    assert.equal(
        buildFtsQuery("What values can optimization_goal take?"),
        '"what" OR "values" OR "can" OR "optimization_goal" OR "take"'
    );
});

test("exact API terms still match", () => {
    const dal = ftsTable();
    assert.deepEqual(run(dal, "optimization_goal"), [1]);
    assert.deepEqual(run(dal, "/adgroup/create/"), [1]);
    assert.deepEqual(run(dal, "/open_api/v1.3/adgroup/create/"), [1]);
});

test("hostile input never throws", () => {
    const dal = ftsTable();
    const inputs = ['"', "*", "(", "NEAR(a b)", "-x", "AND OR NOT", "a:b", "^start", "col:value", '"unclosed', "💥 שלום", "", "   "];
    for (const input of inputs) {
        assert.doesNotThrow(() => run(dal, input), `input: ${JSON.stringify(input)}`);
    }
});

test("operator words are searched as plain words", () => {
    const dal = ftsTable();
    assert.doesNotThrow(() => run(dal, "rate AND limits"));
    assert.ok(run(dal, "rate AND limits").includes(2));
});

test("text with no word left after cleaning returns null", () => {
    assert.equal(buildFtsQuery(""), null);
    assert.equal(buildFtsQuery("  "), null);
    assert.equal(buildFtsQuery('"*()'), null);
    assert.equal(buildFtsQuery("💥"), null);
});

test("at most 12 distinct words are kept, duplicates removed", () => {

    // build a 5,000-character string of w0 … w999 repeated:
    const words: string[] = [];
    for (let i = 0; i < 1000; i++) {
        words.push(`w${i}`);
    }
    let long = "";
    while (long.length < 5000) {
        long += words.join(" ") + " ";
    }
    long = long.slice(0, 5000);

    const query = buildFtsQuery(long)!;
    assert.equal(query.split(" OR ").length, 12);

    const dal = ftsTable();
    assert.doesNotThrow(() => run(dal, long));

    // repeated words count once, ignoring case:
    assert.equal(buildFtsQuery("video video VIDEO"), '"video"');

});

test("more matching words rank higher", () => {
    const dal = ftsTable();
    assert.equal(run(dal, "list comments owned video")[0], 3);
});
