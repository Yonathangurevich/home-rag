import { Dal, dal } from "../utils/dal";
import { EmbeddingService, embeddingService } from "./embedding-service";

export class DocsEmbedWorker {

    private dal: Dal;
    private embedder: Pick<EmbeddingService, "embedChunk">;

    public constructor(dal: Dal, embedder: Pick<EmbeddingService, "embedChunk">) {
        this.dal = dal;
        this.embedder = embedder;
    }

    // count the chunks still waiting for a vector:
    public pendingCount(): number {
        return this.dal.executeGet("select count(*) as c from doc_chunks where embedded = 0").c;
    }

    // embed the next queued chunk, returns false when the queue is empty:
    public async processNext(): Promise<boolean> {

        // pick one queued chunk with its page title:
        const row = this.dal.executeGet(
            "select c.id, c.heading, c.content, p.title as page_title from doc_chunks c join doc_pages p on p.id = c.page_id where c.embedded = 0 order by c.id limit 1"
        );

        // nothing queued:
        if (!row) {
            return false;
        }

        // embed outside any transaction, a throw leaves the queue as it was:
        const vector = await this.embedder.embedChunk(row.page_title, row.heading, row.content);

        this.dal.transaction(() => {

            // the page may have been re-sent meanwhile, then this chunk is gone and the vector is dropped
            // (chunk ids are AUTOINCREMENT, so a replaced chunk never comes back under the same id):
            const stillQueued = this.dal.executeGet(
                "select id from doc_chunks where id = ? and embedded = 0",
                [row.id]
            );
            if (!stillQueued) {
                return;
            }

            // store the vector and mark the chunk as embedded:
            this.dal.executeRun("insert into doc_chunk_vectors (chunk_id, embedding) values (?, ?)", [row.id, vector]);
            this.dal.executeRun("update doc_chunks set embedded = 1 where id = ?", [row.id]);
        });

        return true;
    }

}

export const docsEmbedWorker = new DocsEmbedWorker(dal, embeddingService);
