import { buildFtsQuery } from "../utils/fts-query";
import { Dal, dal } from "../utils/dal";
import { EmbeddingService, embeddingService } from "./embedding-service";

export class DocsSearchService {

    private dal: Dal;
    // stored for the hybrid search (task 5.3), public so the unused field passes tsc:
    public readonly embedder: Pick<EmbeddingService, "embedQuery">;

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

}

export const docsSearchService = new DocsSearchService(dal, embeddingService);
