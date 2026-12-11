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

    public registerUpdateEntryTool(server: McpServer): void {
        const name = "update_entry";
        const config = {
            description: "Update a saved entry. Give its id and only the fields that change: title, description, content, tags " +
            "(tags replace the old list; existing tag names only, see list_tags). " +
            "Every update creates a new version and keeps the old one, so nothing is lost (see list_versions). " +
            "If you change what the entry is about, update description too: search matches title, description and tags, not content. " +
            "Returns the updated entry with its new current_version.",

            inputSchema: z.object({
                id: z.string().describe("Entry id"),
                title: z.string().optional().describe("Optional: new short specific name"),
                description: z.string().optional().describe("Optional: new 1-3 sentences (this is what search matches)"),
                content: z.string().optional().describe("Optional: new full text, stored exactly as given"),
                tags: z.array(z.string()).optional().describe("Optional: new list of existing tag names, replaces the old list")
            })
        }
        const updateEntry = (args: { id: string, title?: string, description?: string, content?: string, tags?: string[] }) => toolLogger.run(name, () => {
            const { id, ...patch } = args;
            return entryService.updateEntry(id, patch);
        });
        server.registerTool(name, config, updateEntry);
    }

    public registerListVersionsTool(server: McpServer): void {
        const name = "list_versions";
        const config = {
            description: "List every version of an entry, newest first: [{ version, title, created_at }]. " +
            "The highest version is the current state. Use get_version to read an old one, restore_version to bring it back.",

            inputSchema: z.object({
                id: z.string().describe("Entry id")
            })
        }
        const listVersions = (args: { id: string }) => toolLogger.run(name, () => entryService.listVersions(args.id));
        server.registerTool(name, config, listVersions);
    }

    public registerGetVersionTool(server: McpServer): void {
        const name = "get_version";
        const config = {
            description: "Read one version of an entry exactly as it was: { id, version, title, description, content, tags, created_at }.",

            inputSchema: z.object({
                id: z.string().describe("Entry id"),
                version: z.number().describe("Version number, from list_versions")
            })
        }
        const getVersion = (args: { id: string, version: number }) => toolLogger.run(name, () => entryService.getVersion(args.id, args.version));
        server.registerTool(name, config, getVersion);
    }

    public registerRestoreVersionTool(server: McpServer): void {
        const name = "restore_version";
        const config = {
            description: "Bring back an old version of an entry. This saves its title, description, content and tags as a NEW version " +
            "(the history is kept, nothing is overwritten). Returns the updated entry with its new current_version.",

            inputSchema: z.object({
                id: z.string().describe("Entry id"),
                version: z.number().describe("Version number to bring back, from list_versions")
            })
        }
        const restoreVersion = (args: { id: string, version: number }) => toolLogger.run(name, () => entryService.restoreVersion(args.id, args.version));
        server.registerTool(name, config, restoreVersion);
    }

    public registerDeleteEntryTool(server: McpServer): void {
        const name = "delete_entry";
        const config = {
            description: "Delete a saved entry. It disappears from search_entries, list_entries and get_entry. " +
            "Its rows and versions are kept in the database, but there is no undelete tool, so delete only when the user asks for it. " +
            "Returns { id, deleted: true }.",

            inputSchema: z.object({
                id: z.string().describe("Entry id")
            })
        }
        const deleteEntry = (args: { id: string }) => toolLogger.run(name, () => entryService.deleteEntry(args.id));
        server.registerTool(name, config, deleteEntry);
    }

    public registerListEntriesTool(server: McpServer): void {
        const name = "list_entries";
        const config = {
            description: "List saved entries (no content), newest change first: [{ id, title, description, tags, current_version, updated_at }]. " +
            "Optional tag lists only entries with that existing tag. " +
            "Use it to browse; to find something by meaning, search_entries is better; to read one, get_entry.",

            inputSchema: z.object({
                tag: z.string().optional().describe("Optional: only entries with this existing tag")
            })
        }
        const listEntries = (args: { tag?: string }) => toolLogger.run(name, () => entryService.listEntries(args.tag));
        server.registerTool(name, config, listEntries);
    }

}

export const entryToolsRegister = new EntryToolsRegister();
