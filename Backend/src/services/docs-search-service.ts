import { ClientError } from "../models/client-error";
import { StatusCode } from "../models/enums";
import { appConfig } from "../utils/app-config";
import { buildFtsQuery } from "../utils/fts-query";
import { Dal, dal } from "../utils/dal";
import { EmbeddingService, embeddingService } from "./embedding-service";

// reciprocal rank fusion: each list adds 1 / (k + rank) per id, rank is 1-based (rank = index + 1).
// returns all ids, best score first, ties keep the order they were first seen:
export function mergeByRank(lists: number[][], k = 60): { chunkId: number; score: number }[] {

    // add up the score of every id over all lists:
    const scores = new Map<number, number>();
    for (const list of lists) {
        list.forEach((chunkId, i) => {
            scores.set(chunkId, (scores.get(chunkId) ?? 0) + 1 / (k + i + 1));
        });
    }

    // map keeps insertion order and the sort is stable, so ties stay in first-seen order:
    return [...scores].map(([chunkId, score]) => ({ chunkId, score })).sort((a, b) => b.score - a.score);
}

export type DocSearchResult = {
    chunkId: number;
    source: string;
    pageTitle: string;
    heading: string;
    url: string;
    snippet: string;
    score: number;
};

export class DocsSearchService {

    private dal: Dal;
    private embedder: Pick<EmbeddingService, "embedQuery">;

    public constructor(dal: Dal, embedder: Pick<EmbeddingService, "embedQuery">) {
        this.dal = dal;
        this.embedder = embedder;
    }

    // keyword side: FTS5 match on heading and content, best bm25 match first:
    public keywordSearch(text: string, sourceId: number | null, k: number): { chunkId: number; snippet: string }[] {

        // build the safe fts query, nothing left to search for means no results:
        const query = buildFtsQuery(text);
        if (query === null) {
            return [];
        }

        // one row per matching chunk, the snippet comes from the content column:
        let sql = `select f.rowid as chunkId, snippet(doc_chunks_fts, 1, '', '', ' … ', 32) as snippet
            from doc_chunks_fts f
            join doc_chunks c on c.id = f.rowid
            join doc_pages p on p.id = c.page_id
            where doc_chunks_fts match ?`;
        const params: (string | number)[] = [query];

        // optional filter by source:
        if (sourceId !== null) {
            sql += " and p.source_id = ?";
            params.push(sourceId);
        }

        // best match first, at most k rows:
        sql += " order by bm25(doc_chunks_fts) limit ?";
        params.push(k);

        const rows = this.dal.executeAll(sql, params);

        // copy into plain objects:
        return rows.map(r => ({ chunkId: Number(r.chunkId), snippet: r.snippet }));
    }

    // vector side: KNN over the doc chunk vectors, closest first:
    public vectorSearch(vector: Float32Array, sourceId: number | null, k: number): { chunkId: number; distance: number }[] {

        // KNN without a filter:
        const rows = sourceId === null ? this.dal.executeAll(
            "select chunk_id, distance from doc_chunk_vectors where embedding match ? and k = ? order by distance",
            [vector, k]
        ) : this.dal.executeAll(
            // the source filter is inside the KNN query, so k rows are all from this source (AD-6):
            "select chunk_id, distance from doc_chunk_vectors where embedding match ? and k = ? and chunk_id in (select c.id from doc_chunks c join doc_pages p on p.id = c.page_id where p.source_id = ?) order by distance",
            [vector, k, sourceId]
        );

        // copy into plain objects:
        return rows.map(r => ({ chunkId: Number(r.chunk_id), distance: r.distance }));
    }

    // hybrid search (AD-11): keyword and vector sides merged by rank, with the page and source of each chunk:
    public async searchDocs(query: string, source?: string, limit = appConfig.docSearchDefaultLimit): Promise<DocSearchResult[]> {

        // validate query:
        if (!query.trim()) {
            throw new ClientError(StatusCode.UnprocessableContent, "query is required.");
        }

        // validate limit:
        if (!Number.isInteger(limit) || limit < 1 || limit > appConfig.docSearchMaxLimit) {
            throw new ClientError(StatusCode.UnprocessableContent, `limit must be an integer from 1 to ${appConfig.docSearchMaxLimit}.`);
        }

        // resolve the source before embedding, so an unknown source fails first:
        const sourceId = this.resolveSourceId(source);

        // keyword side:
        const keyword = this.keywordSearch(query, sourceId, appConfig.docSearchCandidates);

        // vector side, a model error is not caught here:
        const vector = await this.embedder.embedQuery(query);
        const nearest = this.vectorSearch(vector, sourceId, appConfig.docSearchCandidates);

        // merge both ranked lists and keep the best of them:
        const merged = mergeByRank([
            keyword.map(r => r.chunkId),
            nearest.map(r => r.chunkId),
        ]).slice(0, limit);

        // nothing found:
        if (merged.length === 0) {
            return [];
        }

        // load all merged chunks with their page and source in one query:
        const placeholders = merged.map(() => "?").join(", ");
        const rows = this.dal.executeAll(
            `select c.id, c.heading, c.content, p.title, p.url, s.name
            from doc_chunks c
            join doc_pages p on p.id = c.page_id
            join doc_sources s on s.id = p.source_id
            where c.id in (${placeholders})`,
            merged.map(m => m.chunkId)
        );
        const rowsById = new Map<number, any>(rows.map(r => [Number(r.id), r]));

        // keyword snippets, by chunk id:
        const keywordSnippets = new Map<number, string>(keyword.map(r => [r.chunkId, r.snippet]));

        // build the results in merged order:
        const results: DocSearchResult[] = [];
        for (const hit of merged) {
            const row = rowsById.get(hit.chunkId);
            if (!row) {
                continue;
            }

            // use the keyword snippet when keyword search found the chunk, else the start of the content:
            let snippet = keywordSnippets.get(hit.chunkId);
            if (snippet === undefined) {
                const content: string = row.content;
                snippet = content.length > appConfig.docSnippetChars
                    ? `${content.slice(0, appConfig.docSnippetChars)}…`
                    : content;
            }

            results.push({
                chunkId: hit.chunkId,
                source: row.name,
                pageTitle: row.title,
                heading: row.heading,
                url: row.url,
                snippet,
                score: hit.score,
            });
        }

        return results;
    }

    // turn a source name into its id, no name means all sources:
    private resolveSourceId(name: string | undefined): number | null {

        // no source given, search all:
        if (!name) {
            return null;
        }

        // look the source up by name:
        const row = this.dal.executeGet("select id from doc_sources where name = ?", [name]);
        if (!row) {
            const known = this.dal.executeAll("select name from doc_sources order by name").map(r => r.name).join(", ");
            throw new ClientError(StatusCode.NotFound, `unknown source "${name}". Known sources: ${known}.`);
        }

        return Number(row.id);
    }

}

export const docsSearchService = new DocsSearchService(dal, embeddingService);
