import { ClientError } from "../models/client-error";
import { StatusCode } from "../models/enums";
import { appConfig } from "../utils/app-config";
import { Dal, dal } from "../utils/dal";

export type DocChunkRead = {
    chunkId: number;
    source: string;
    pageTitle: string;
    heading: string;
    url: string;
    content: string;
};

export type DocPageRead = {
    source: string;
    slug: string;
    title: string;
    url: string;
    chunks: { chunkId: number; ordinal: number; heading: string; content: string }[];
    nextCursor: number | null;
};

export class DocsReadService {

    private dal: Dal;

    public constructor(dal: Dal) {
        this.dal = dal;
    }

    // one chunk with its page and source (for get_doc_chunk):
    public getChunk(chunkId: number): DocChunkRead {

        // join the chunk to its page and source:
        const row = this.dal.executeGet(
            `select c.id, c.heading, c.content, p.title, p.url, s.name
            from doc_chunks c
            join doc_pages p on p.id = c.page_id
            join doc_sources s on s.id = p.source_id
            where c.id = ?`,
            [chunkId]
        );
        if (!row) {
            throw new ClientError(StatusCode.NotFound, `chunk ${chunkId} not found.`);
        }

        // copy into a plain object:
        return {
            chunkId: Number(row.id),
            source: row.name,
            pageTitle: row.title,
            heading: row.heading,
            url: row.url,
            content: row.content,
        };
    }

    // one part of a page, from the ordinal cursor on (for get_doc_page):
    public getPage(source: string, slug: string, cursor = 0): DocPageRead {

        // validate the cursor:
        if (!Number.isInteger(cursor) || cursor < 0) {
            throw new ClientError(StatusCode.UnprocessableContent, "cursor must be an integer of 0 or more.");
        }

        // resolve the source, an unknown source fails first:
        const sourceId = this.resolveSourceId(source);

        // look the page up by source and slug:
        const page = this.dal.executeGet("select id, title, url from doc_pages where source_id = ? and slug = ?", [sourceId, slug]);
        if (!page) {
            throw new ClientError(StatusCode.NotFound, `page "${slug}" not found in source "${source}".`);
        }

        // load the chunks from the cursor on, in ordinal order:
        const rows = this.dal.executeAll(
            "select id, ordinal, heading, content from doc_chunks where page_id = ? and ordinal >= ? order by ordinal",
            [page.id, cursor]
        );

        // add chunks while the total stays within the limit, always at least one:
        const chunks: DocPageRead["chunks"] = [];
        let total = 0;
        let nextCursor: number | null = null;
        for (const row of rows) {
            const length: number = row.content.length;
            if (chunks.length > 0 && total + length > appConfig.docResponseMaxChars) {
                nextCursor = Number(row.ordinal);
                break;
            }

            chunks.push({
                chunkId: Number(row.id),
                ordinal: Number(row.ordinal),
                heading: row.heading,
                content: row.content,
            });
            total += length;
        }

        return { source, slug, title: page.title, url: page.url, chunks, nextCursor };
    }

    // counts per source, same numbers as the ingest status (for list_doc_sources):
    public listSources(): { name: string; pages: number; chunks: number; pendingEmbeddings: number }[] {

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
        return rows.map(r => ({
            name: r.name,
            pages: Number(r.pages),
            chunks: Number(r.chunks),
            pendingEmbeddings: Number(r.pending),
        }));
    }

    // pages of one source by slug, optionally filtered by a slug prefix (for list_doc_pages):
    public listPages(source: string, prefix?: string, cursor?: string): { pages: { slug: string; title: string }[]; nextCursor: string | null } {

        // resolve the source, an unknown source fails first:
        const sourceId = this.resolveSourceId(source);

        // pages of this source:
        let sql = "select slug, title from doc_pages where source_id = ?";
        const params: (string | number)[] = [sourceId];

        // prefix filter, substr instead of like because "_" is a wildcard in like:
        if (prefix) {
            sql += " and substr(slug, 1, length(?)) = ?";
            params.push(prefix, prefix);
        }

        // keyset paging: continue after the last slug of the previous call:
        if (cursor) {
            sql += " and slug > ?";
            params.push(cursor);
        }

        // slug order, one extra row tells whether there is a next page:
        sql += " order by slug limit ?";
        params.push(appConfig.docListPageSize + 1);

        const rows = this.dal.executeAll(sql, params);

        // the extra row is not returned, it only sets the next cursor:
        const hasMore = rows.length > appConfig.docListPageSize;
        const pages = rows.slice(0, appConfig.docListPageSize).map(r => ({ slug: r.slug, title: r.title }));
        const nextCursor = hasMore ? pages[pages.length - 1].slug : null;

        return { pages, nextCursor };
    }

    // turn a source name into its id, an unknown name is a 404 that lists the known sources:
    private resolveSourceId(name: string): number {

        // look the source up by name:
        const row = this.dal.executeGet("select id from doc_sources where name = ?", [name]);
        if (!row) {
            const known = this.dal.executeAll("select name from doc_sources order by name").map(r => r.name).join(", ");
            throw new ClientError(StatusCode.NotFound, `unknown source "${name}". Known sources: ${known}.`);
        }

        return Number(row.id);
    }

}

export const docsReadService = new DocsReadService(dal);
