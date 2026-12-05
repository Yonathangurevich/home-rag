import fs from "fs";
import path from "path";
import { docsReadService } from "../services/docs-read-service";
import { docsSearchService } from "../services/docs-search-service";
import { dal } from "../utils/dal";

// the answer key, written by hand (see tiktok-eval.json):
type EvalQuestion = {
    id: number;
    kind: "full" | "partial" | "missing";
    expected: string[];
    question: string;
};

type EvalFile = {
    source: string;
    note: string;
    questions: EvalQuestion[];
};

// one row of the report per question:
type EvalRow = {
    id: number;
    kind: string;
    rank: number | null;
    hit5: boolean;
    ms: number;
    top3: string[];
};

async function main(): Promise<void> {

    // load the answer key:
    const evalFile: EvalFile = JSON.parse(fs.readFileSync(path.join(__dirname, "tiktok-eval.json"), "utf8"));
    const source = evalFile.source;

    // warn when the embeddings are not finished, the vector side is then incomplete:
    const sourceInfo = docsReadService.listSources().find(s => s.name === source);
    const pending = sourceInfo ? sourceInfo.pendingEmbeddings : 0;
    console.log(`source: ${source}, chunks: ${sourceInfo?.chunks ?? 0}, pending embeddings: ${pending}`);
    if (pending > 0) {
        console.log(`WARNING: ${pending} chunks are not embedded yet; vector results are incomplete, this is not a valid baseline.`);
    }
    console.log("");

    // run every question in order:
    const rows: EvalRow[] = [];
    for (const q of evalFile.questions) {

        // search the real docs, timed:
        const t0 = performance.now();
        const results = await docsSearchService.searchDocs(q.question, source, 20);
        const ms = Math.round(performance.now() - t0);

        // map the chunk ids to their page slugs in one query:
        const slugById = new Map<number, string>();
        if (results.length > 0) {
            const placeholders = results.map(() => "?").join(", ");
            const slugRows = dal.executeAll(
                `select c.id, p.slug from doc_chunks c join doc_pages p on p.id = c.page_id where c.id in (${placeholders})`,
                results.map(r => r.chunkId)
            );
            for (const row of slugRows) {
                slugById.set(Number(row.id), row.slug);
            }
        }
        const slugs = results.map(r => slugById.get(r.chunkId) ?? "?");

        // rank = 1-based position of the first result that is an expected slug:
        const index = slugs.findIndex(s => q.expected.includes(s));
        const rank = index === -1 ? null : index + 1;
        rows.push({ id: q.id, kind: q.kind, rank, hit5: rank !== null && rank <= 5, ms, top3: slugs.slice(0, 3) });
    }

    // one fixed-width line per question:
    console.log("#id  kind     hit5  rank  ms     top3");
    for (const r of rows) {
        const id = `#${r.id}`.padEnd(5);
        const kind = r.kind.padEnd(9);
        const hit5 = (r.hit5 ? "yes" : "no").padEnd(6);
        const rank = (r.rank === null ? "-" : String(r.rank)).padEnd(6);
        const ms = String(r.ms).padEnd(7);
        console.log(`${id}${kind}${hit5}${rank}${ms}top3: ${r.top3.join(", ")}`);
    }

    // summary numbers:
    const top5 = rows.filter(r => r.hit5).length;
    const fullRows = rows.filter(r => r.kind === "full");
    const fullTop5 = fullRows.filter(r => r.hit5).length;
    const exactRows = rows.filter(r => r.id >= 12 && r.id <= 15);
    const exactTop3 = exactRows.filter(r => r.rank !== null && r.rank <= 3).length;

    // median of the search times:
    const sorted = rows.map(r => r.ms).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length === 0 ? 0 : sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);

    console.log("");
    console.log(`top-5 hits: ${top5}/${rows.length}`);
    console.log(`top-5 hits for kind=full: ${fullTop5}/${fullRows.length}`);
    console.log(`exact-term questions (ids 12-15) in top 3: ${exactTop3}/${exactRows.length}`);
    console.log(`median search ms: ${median}`);
}

// a report, not a test: exit 0 when it ran, 1 when it failed:
main()
    .then(() => process.exit(0))
    .catch(err => {
        console.error(err);
        process.exit(1);
    });
