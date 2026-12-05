import { localhostHostValidation } from "@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation";
import { healthController } from "./controllers/health-controller";
import { mcpController } from "./controllers/mcp-controller";
import { docsController } from "./controllers/docs-controller";
import { startChecker } from "./utils/start-checker";
import { appConfig } from "./utils/app-config";
import e from "express";

class StartApp {

    // build the server:
    public build(): e.Express {

        // create express app:
        const server = e();

        // DNS rebinding protection when bound to localhost (a foreign Host header gets 403):
        if (["127.0.0.1", "localhost", "::1"].includes(appConfig.host)) {
            server.use(localhostHostValidation());
        }

        // register controllers:
        server.use(healthController.route);
        server.use(mcpController.route);
        server.use(docsController.route);
        
        return server;
    }
    
    public async start(): Promise<e.Express> {
        
        await startChecker.check();

        return this.build();
    }

}

export const startApp = new StartApp();