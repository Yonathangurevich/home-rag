import { createHash } from "node:crypto";
import { DocPageModel } from "../models/doc-page-model";
import { Dal, dal } from "../utils/dal";
import { docChunker } from "../utils/doc-chunker";

export type IngestStatus = "inserted" | "updated" | "unchanged";

export class DocsIngestService {

    private dal: Dal;
    private chunker: Pick<typeof docChunker, "chunkPage">;

    public constructor(dal: Dal, chunker: Pick<typeof docChunker, "chunkPage">) {
        this.dal = dal;
        this.chunker = chunker;
    }

    // write one page and its chunks (no embedding here, the worker does that later):
    public ingestPage(sourceId: number, page: DocPageModel): IngestStatus {

        // validate the page (throws ClientError):
        page.validate();

        // hash the content, scrapedAt is left out on purpose:
        const contentHash = this.hashContent(page);

        // look up the existing page for this source and slug:
        const existing = this.dal.executeGet(
            "select id, content_hash from doc_pages where source_id = ? and slug = ?",
            [sourceId, page.slug]
        );

        // same content already stored, nothing to write:
        if (existing && existing.content_hash === contentHash) {
            return "unchanged";
        }

        // chunk the page before the transaction:
        const chunks = this.chunker.chunkPage(page);

        this.dal.transaction(() => {

            let pageId: number;

            if (existing) {
                pageId = existing.id;

                // delete the old vectors and FTS rows of the old chunks first:
                const oldChunks: { id: number }[] = this.dal.executeAll(
                    "select id from doc_chunks where page_id = ?", [pageId]
                );
                for (const chunk of oldChunks) {
                    this.dal.executeRun("delete from doc_chunk_vectors where chunk_id = ?", [chunk.id]);
                    this.dal.executeRun("delete from doc_chunks_fts where rowid = ?", [chunk.id]);
                }

                // delete the old chunks, then update the page row:
                this.dal.executeRun("delete from doc_chunks where page_id = ?", [pageId]);
                this.dal.executeRun(
                    "update doc_pages set url = ?, title = ?, content_hash = ?, scraped_at = ?, updated_at = datetime('now') where id = ?",
                    [page.url, page.title, contentHash, page.scrapedAt, pageId]
                );
            } else {

                // insert the new page row:
                const result = this.dal.executeRun(
                    "insert into doc_pages (source_id, slug, url, title, content_hash, scraped_at) values (?,?,?,?,?,?)",
                    [sourceId, page.slug, page.url, page.title, contentHash, page.scrapedAt]
                );
                pageId = Number(result.lastInsertRowid);
            }

            // insert each chunk and its FTS row (embedded defaults to 0):
            for (const chunk of chunks) {
                const result = this.dal.executeRun(
                    "insert into doc_chunks (page_id, ordinal, heading, content) values (?,?,?,?)",
                    [pageId, chunk.ordinal, chunk.heading, chunk.content]
                );
                const chunkId = Number(result.lastInsertRowid);
                this.dal.executeRun(
                    "insert into doc_chunks_fts (rowid, heading, content) values (?,?,?)",
                    [chunkId, chunk.heading, chunk.content]
                );
            }
        });

        return existing ? "updated" : "inserted";
    }

    // sha256 of the page content (scrapedAt is not part of it):
    private hashContent(page: DocPageModel): string {
        const json = JSON.stringify({ title: page.title, slug: page.slug, url: page.url, blocks: page.blocks });
        return createHash("sha256").update(json).digest("hex");
    }

}

export const docsIngestService = new DocsIngestService(dal, docChunker);
