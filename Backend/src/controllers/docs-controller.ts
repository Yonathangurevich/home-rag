import express, { Request, Response, Router } from "express";
import { ClientError } from "../models/client-error";
import { StatusCode } from "../models/enums";
import { DocsIngestService, docsIngestService } from "../services/docs-ingest-service";
import { securityMiddleware } from "../middleware/security-middleware";
import { appConfig } from "../utils/app-config";

export class DocsController {

    public route: Router = express.Router();

    private ingestService: DocsIngestService;

    public constructor(ingestService: DocsIngestService) {
        this.ingestService = ingestService;
        // token is checked first, so the body is only read for authorised callers:
        this.route.post("/api/docs/pages", securityMiddleware.verifyIngestToken, express.json({ limit: appConfig.ingestBodyLimit }), this.ingestPages);
        this.route.get("/api/docs/status", securityMiddleware.verifyIngestToken, this.showStatus);
    }

    // arrow functions, so `this` works when express calls them unbound:
    private ingestPages = async (request: Request, response: Response): Promise<void> => {
        try {

            // write the batch (throws ClientError for a bad source or page count):
            const result = this.ingestService.ingestBatch(request.body?.source, request.body?.pages);

            response.status(StatusCode.OK).json(result);
        }
        catch (err: unknown) {
            this.sendError("POST /api/docs/pages", err, response);
        }
    };

    private showStatus = async (_request: Request, response: Response): Promise<void> => {
        try {

            // counts per source:
            const status = this.ingestService.getStatus();

            response.status(StatusCode.OK).json(status);
        }
        catch (err: unknown) {
            this.sendError("GET /api/docs/status", err, response);
        }
    };

    // a ClientError goes back to the caller, anything else is logged and hidden:
    private sendError(route: string, err: unknown, response: Response): void {
        if (err instanceof ClientError) {
            response.status(err.status).json({ error: err.message });
            return;
        }

        const message = err instanceof Error ? err.message : String(err);
        console.error(`${route} status=error error=${message}`);
        response.status(StatusCode.InternalServerError).json({ error: "Internal error" });
    }

}

export const docsController = new DocsController(docsIngestService);
