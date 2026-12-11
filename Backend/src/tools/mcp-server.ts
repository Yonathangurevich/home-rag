import { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import { tagToolsRegister } from "./tag-tools-register";
import { entryToolsRegister } from "./entry-tools-register";
import { docsToolsRegister } from "./docs-tools-register";

class HomeRagMcpServer {

    public create(): McpServer {
        
        // create mcp server:
        const mcpServer =  new McpServer({
            name: "home-rag",
            version: "1.0.0"
        });
        
        // register the tools:
        tagToolsRegister.registerGetAllTagsTool(mcpServer);
        tagToolsRegister.registerAddTagTool(mcpServer);
        entryToolsRegister.registerSaveEntryTool(mcpServer);
        entryToolsRegister.registerGetEntryTool(mcpServer);
        entryToolsRegister.registerSearchEntriesTool(mcpServer);
        entryToolsRegister.registerUpdateEntryTool(mcpServer);
        entryToolsRegister.registerListVersionsTool(mcpServer);
        entryToolsRegister.registerGetVersionTool(mcpServer);
        entryToolsRegister.registerRestoreVersionTool(mcpServer);
        entryToolsRegister.registerDeleteEntryTool(mcpServer);
        entryToolsRegister.registerListEntriesTool(mcpServer);
        docsToolsRegister.registerSearchDocsTool(mcpServer);
        docsToolsRegister.registerGetDocChunkTool(mcpServer);
        docsToolsRegister.registerGetDocPageTool(mcpServer);
        docsToolsRegister.registerListDocSourcesTool(mcpServer);
        docsToolsRegister.registerListDocPagesTool(mcpServer);

        // return mcp server:
        return mcpServer
    }

    

}

export const homeRagMcpServer = new HomeRagMcpServer();