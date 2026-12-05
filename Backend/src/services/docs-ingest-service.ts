import { createHash } from "node:crypto";
import { ClientError } from "../models/client-error";
import { DocPageModel } from "../models/doc-page-model";
import { StatusCode } from "../models/enums";
import { appConfig } from "../utils/app-config";
import { Dal, dal } from "../utils/dal";
import { docChunker } from "../utils/doc-chunker";

export type IngestStatus = "inserted" | "updated" | "unchanged";

export type IngestResult = {
    inserted: number;
    updated: number;
    unchanged: number;
    rejected: { slug: string; reason: string }[];
};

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

    // write a batch of pages from one source, bad pages are rejected one by one:
    public ingestBatch(sourceName: string, pages: unknown[]): IngestResult {

        // validate the source name:
        if (typeof sourceName !== "string" || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(sourceName)) {
            throw new ClientError(StatusCode.UnprocessableContent, "source must be lowercase letters, digits and '-' (max 100).");
        }

        // validate the number of pages:
        if (!Array.isArray(pages) || pages.length < 1 || pages.length > appConfig.ingestMaxPages) {
            throw new ClientError(StatusCode.UnprocessableContent, `pages must be an array of 1 to ${appConfig.ingestMaxPages} pages.`);
        }

        // get or create the source once for the whole batch:
        const sourceId = this.resolveSourceId(sourceName);

        const result: IngestResult = { inserted: 0, updated: 0, unchanged: 0, rejected: [] };

        // write each page, a rejected page does not stop the others:
        for (let i = 0; i < pages.length; i++) {
            const raw = pages[i];

            // use the slug when it is a non-empty string, else the index:
            const rawSlug = typeof raw === "object" && raw !== null ? (raw as DocPageModel).slug : undefined;
            const slug = typeof rawSlug === "string" && rawSlug !== "" ? rawSlug : `#${i}`;

            // a page must be an object:
            if (typeof raw !== "object" || raw === null) {
                result.rejected.push({ slug, reason: "page must be an object." });
                continue;
            }

            try {
                const status = this.ingestPage(sourceId, new DocPageModel(raw as DocPageModel));
                result[status]++;
            } catch (err) {

                // a client error rejects only this page, anything else fails the whole request:
                if (err instanceof ClientError) {
                    result.rejected.push({ slug, reason: err.message });
                    continue;
                }
                throw err;
            }
        }

        return result;
    }

    // counts per source: pages, chunks and chunks still waiting for a vector:
    public getStatus(): { sources: { name: string; pages: number; chunks: number; pending: number }[] } {

        // one row per source, sources without pages or chunks still show with 0:
        const rows = this.dal.executeAll(`
            select s.name as name,
                   coalesce(count(distinct p.id), 0) as pages,
                   coalesce(count(c.id), 0) as chunks,
                   coalesce(sum(case when c.embedded = 0 then 1 else 0 end), 0) as pending
            from doc_sources s
            left join doc_pages p on p.source_id = s.id
            left join doc_chunks c on c.page_id = p.id
            group by s.id, s.name
            order by s.name
        `);

        // copy into plain objects (node:sqlite rows have no prototype):
        return { sources: rows.map(r => ({ name: r.name, pages: r.pages, chunks: r.chunks, pending: r.pending })) };
    }

    // get the id of a source by name, create it when it does not exist yet:
    private resolveSourceId(name: string): number {
        this.dal.executeRun("insert into doc_sources (name) values (?) on conflict(name) do nothing", [name]);
        return this.dal.executeGet("select id from doc_sources where name = ?", [name]).id;
    }

    // sha256 of the page content (scrapedAt is not part of it):
    private hashContent(page: DocPageModel): string {
        const json = JSON.stringify({ title: page.title, slug: page.slug, url: page.url, blocks: page.blocks });
        return createHash("sha256").update(json).digest("hex");
    }

}

export const docsIngestService = new DocsIngestService(dal, docChunker);
