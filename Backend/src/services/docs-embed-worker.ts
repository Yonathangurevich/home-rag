import { appConfig } from "../utils/app-config";
import { Dal, dal } from "../utils/dal";
import { EmbeddingService, embeddingService } from "./embedding-service";

export class DocsEmbedWorker {

    private dal: Dal;
    private embedder: Pick<EmbeddingService, "embedChunk">;

    // loop state: running flag and the promise of the loop:
    private running = false;
    private loopPromise: Promise<void> | null = null;

    // drain logging: chunks embedded since the last drain, and when the first of them started:
    private embeddedSinceDrain = 0;
    private drainStart = 0;

    public constructor(dal: Dal, embedder: Pick<EmbeddingService, "embedChunk">) {
        this.dal = dal;
        this.embedder = embedder;
    }

    // start the background loop, does nothing if it is already running:
    public start(idleMs = appConfig.embedWorkerIdleMs, errorMs = appConfig.embedWorkerErrorMs): void {

        // one loop only:
        if (this.running) {
            return;
        }

        // mark running and start the loop (not awaited):
        this.running = true;
        this.loopPromise = this.loop(idleMs, errorMs);
    }

    // stop the loop and wait until its current step has finished:
    public async stop(): Promise<void> {
        this.running = false;
        await this.loopPromise;
    }

    // embed one chunk at a time until stopped, never throws out of the loop:
    private async loop(idleMs: number, errorMs: number): Promise<void> {
        while (this.running) {
            try {

                // embed the next chunk:
                const took = await this.processNext();

                if (took) {

                    // remember when the first chunk of this batch started:
                    if (this.embeddedSinceDrain === 0) {
                        this.drainStart = performance.now();
                    }
                    this.embeddedSinceDrain++;
                }
                else {

                    // queue is empty: log the batch once and wait:
                    if (this.embeddedSinceDrain > 0) {
                        const ms = Math.round(performance.now() - this.drainStart);
                        console.log(`embed-worker status=drained chunks=${this.embeddedSinceDrain} ms=${ms}`);
                        this.embeddedSinceDrain = 0;
                    }
                    await this.wait(idleMs);
                }
            }
            catch (err: any) {

                // a failed embed is logged and retried later, the app keeps running:
                console.error(`embed-worker status=error error=${err.message}`);
                await this.wait(errorMs);
            }
        }
    }

    private wait(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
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
