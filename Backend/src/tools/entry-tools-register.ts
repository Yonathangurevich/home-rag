import { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import z from "zod";
import { entryService } from "../services/entry-service";
import { toolLogger } from "./tool-logger";

class EntryToolsRegister {

    public registerSaveEntryTool(server: McpServer): void {
        const name = "save_entry";
        const config = {
            description: "Save a reusable item (code template, prompt, snippet, notes) so it can be found later by meaning. " +
            "You write the metadata: title = a short specific name (e.g. 'Express JWT auth middleware'); " +
            "description = 1-3 sentences on what it is and when to use it, using the words someone would search with " +
            "— this is what search matches on, the content itself is NOT searched; " +
            "tags = 1 or more EXISTING tag names (call list_tags first; use add_tag only if none fits). " +
            "content is stored and returned byte for byte, up to 1 MB. Returns the saved entry with its id and current_version 1.",

            inputSchema: z.object({
                title: z.string().describe("Short specific name"),
                description: z.string().describe("1-3 sentences: what it is and when to use it (this is what search matches)"),
                content: z.string().describe("The full text to store, returned exactly as given"),
                tags: z.array(z.string()).describe("Existing tag names, at least one, e.g. ['code-template']")
            })
        }
        const saveEntry = (args: { title: string, description: string, content: string, tags: string[] }) => toolLogger.run(name, () => entryService.saveEntry(args));
        server.registerTool(name, config, saveEntry);
    }

    public registerGetEntryTool(server: McpServer): void {
        const name = "get_entry";
        const config = {
            description: "Get one saved entry by id, including its full content exactly as it was saved. " +
            "Use it after search_entries, which returns metadata only. " +
            "Returns { id, title, description, content, tags, current_version, created_at, updated_at }.",

            inputSchema: z.object({
                id: z.string().describe("Entry id from search_entries or save_entry")
            })
        }
        const getEntry = (args: { id: string }) => toolLogger.run(name, () => entryService.getEntry(args.id));
        server.registerTool(name, config, getEntry);
    }

    public registerSearchEntriesTool(server: McpServer): void {
        const name = "search_entries";
        const config = {
            description: "Search saved entries by meaning. Write query as a natural-language description of what you need " +
            "(e.g. 'JWT auth middleware for Express'), not just keywords. Optional tag limits results to one existing tag. " +
            "limit is 1-20, default 5. Returns [{ id, title, description, tags, score }] best first " +
            "(score near 1 = very close); no content — call get_entry with the id to read it.",

            inputSchema: z.object({
                query: z.string().describe("What you are looking for, in natural language"),
                tag: z.string().optional().describe("Optional: only return entries with this existing tag"),
                limit: z.number().optional().describe("Optional: number of results, 1-20 (default 5)")
            })
        }
        const searchEntries = (args: { query: string, tag?: string, limit?: number }) => toolLogger.run(name, () => entryService.searchEntries(args.query, args.tag, args.limit));
        server.registerTool(name, config, searchEntries);
    }

}

export const entryToolsRegister = new EntryToolsRegister();
