import { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import z from "zod";
import { docsSearchService } from "../services/docs-search-service";
import { docsReadService } from "../services/docs-read-service";
import { toolLogger } from "./tool-logger";

class DocsToolsRegister {

    public registerSearchDocsTool(server: McpServer): void {
        const name = "search_docs";
        const config = {
            description: "Search scraped documentation (e.g. the TikTok Business API docs) by meaning and by exact terms at the same time. " +
            "Use it for any question about an API the docs cover. " +
            "Write query as the question in plain words and include exact names you know (endpoint paths like /business/comment/list/, field names like optimization_goal). " +
            "Make query self-contained: name the API family (e.g. Accounts API, Marketing API, Business Messaging API) and the object, never a follow-up like \"that reply\", because several families have near-identical pages. " +
            "Optional source limits the search to one documentation source (see list_doc_sources). " +
            "limit is 1-20, default 8. " +
            "Returns [{ chunkId, source, pageTitle, heading, url, snippet, score }] best first; " +
            "the snippet is only a short excerpt, so call get_doc_chunk with the chunkId before answering. " +
            "When you answer, cite the url. If no result is about the question, say it is not in the indexed docs " +
            "(the scraped copy can be incomplete, so do not claim the official docs lack it) instead of guessing.",

            inputSchema: z.object({
                query: z.string().describe("The question in plain words, plus any exact endpoint or field names"),
                source: z.string().optional().describe("Optional: one source name from list_doc_sources, e.g. 'tiktok-business-api'"),
                limit: z.number().optional().describe("Optional: number of results, 1-20 (default 8)")
            })
        }
        const searchDocs = (args: { query: string, source?: string, limit?: number }) => toolLogger.run(name, () => docsSearchService.searchDocs(args.query, args.source, args.limit));
        server.registerTool(name, config, searchDocs);
    }

    public registerGetDocChunkTool(server: McpServer): void {
        const name = "get_doc_chunk";
        const config = {
            description: "Read one documentation chunk in full (one section of a page, up to 6,000 characters), with its page title, heading and url. " +
            "Use it after search_docs. " +
            "If the answer may continue in the next sections, read the page with get_doc_page.",

            inputSchema: z.object({
                chunkId: z.number().describe("chunkId from search_docs")
            })
        }
        const getDocChunk = (args: { chunkId: number }) => toolLogger.run(name, () => docsReadService.getChunk(args.chunkId));
        server.registerTool(name, config, getDocChunk);
    }

    public registerGetDocPageTool(server: McpServer): void {
        const name = "get_doc_page";
        const config = {
            description: "Read a whole documentation page in order, as its chunks. " +
            "Long pages come in parts of about 40,000 characters: if nextCursor is not null, call again with cursor = nextCursor to read the next part. " +
            "Use it when one chunk is not enough, e.g. to see a full request/response reference. " +
            "Returns { source, slug, title, url, chunks: [{ chunkId, ordinal, heading, content }], nextCursor }.",

            inputSchema: z.object({
                source: z.string().describe("Source name, e.g. 'tiktok-business-api'"),
                slug: z.string().describe("Page slug, e.g. from list_doc_pages or from the url"),
                cursor: z.number().optional().describe("Optional: nextCursor from the previous call")
            })
        }
        const getDocPage = (args: { source: string, slug: string, cursor?: number }) => toolLogger.run(name, () => docsReadService.getPage(args.source, args.slug, args.cursor));
        server.registerTool(name, config, getDocPage);
    }

    public registerListDocSourcesTool(server: McpServer): void {
        const name = "list_doc_sources";
        const config = {
            description: "List the documentation sources that can be searched, with their number of pages and chunks. " +
            "pendingEmbeddings > 0 means meaning-based search is still being built for that source (exact-term search already works)."
        }
        const docSources = () => toolLogger.run(name, () => docsReadService.listSources());
        server.registerTool(name, config, docSources);
    }

    public registerListDocPagesTool(server: McpServer): void {
        const name = "list_doc_pages";
        const config = {
            description: "List the pages of one documentation source by slug (200 per call), optionally only slugs starting with prefix. " +
            "If nextCursor is not null, call again with cursor = nextCursor. " +
            "Use it to browse; to answer a question, search_docs is usually faster.",

            inputSchema: z.object({
                source: z.string().describe("Source name from list_doc_sources"),
                prefix: z.string().optional().describe("Optional: only slugs that start with this, e.g. 'get-comments'"),
                cursor: z.string().optional().describe("Optional: nextCursor from the previous call")
            })
        }
        const listDocPages = (args: { source: string, prefix?: string, cursor?: string }) => toolLogger.run(name, () => docsReadService.listPages(args.source, args.prefix, args.cursor));
        server.registerTool(name, config, listDocPages);
    }

}

export const docsToolsRegister = new DocsToolsRegister();
