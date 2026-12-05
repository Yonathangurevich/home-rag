import { Request, Response, NextFunction } from "express";
import { cyber } from "../utils/cyber";
import { appConfig } from "../utils/app-config";
import { StatusCode } from "../models/enums";
import { errorMessages } from "../utils/error-messages";

class SecurityMiddleware {

    // passed unbound to express routes, so no `this` here:
    public verifyToken(request: Request, response: Response, next: NextFunction): void {
        const key = cyber.getKey(request.headers.authorization, request.headers["x-api-key"]);
        if (!cyber.isValidKey(key, appConfig.mcpToken)) {
            response.status(StatusCode.Unauthorized).json(errorMessages.error401());
            return;
        }
        next();
    }

    // passed unbound to express routes, so no `this` here (not wired to a route yet):
    public verifyIngestToken(request: Request, response: Response, next: NextFunction): void {
        const key = cyber.getKey(request.headers.authorization, request.headers["x-api-key"]);
        if (!cyber.isValidKey(key, appConfig.ingestToken)) {
            response.status(StatusCode.Unauthorized).json(errorMessages.error401());
            return;
        }
        next();
    }

}

export const securityMiddleware = new SecurityMiddleware();