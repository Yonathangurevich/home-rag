import dotenv from "dotenv"; // npm install dotenv
import path from "path";

// Loads .env values into: process.env object:
dotenv.config({ quiet: true });

class AppConfig {

    public readonly environment = process.env.ENVIRONMENT!;
    public readonly isDevelopment = this.environment === "development";
    public readonly isProduction = this.environment === "production";

    public readonly port = Number(process.env.PORT) || 4000;
    public readonly modelId = "onnx-community/embeddinggemma-2-ONNX";

    public readonly dataDir = path.resolve(process.env.DATA_DIR || path.join(__dirname, "../../data"));
    public readonly dbPath = `${this.dataDir}/rag.db`;
    
    public readonly modelCacheDir = `${this.dataDir}/models`;

    public readonly embeddingDimensions = 768;

    public readonly mcpToken = process.env.MCP_TOKEN || "";

    // key for POST /api/docs/pages, LAN only, never the MCP key:
    public readonly ingestToken = process.env.INGEST_TOKEN || "";

    public readonly host = process.env.HOST || "127.0.0.1";

    // requests per caller per window on POST /mcp: one agent session makes far fewer than 120 calls a minute; the limit slows key guessing and runaway loops:
    public readonly mcpRateLimit = Number(process.env.MCP_RATE_LIMIT) || 120;

    // the rate limit window for /mcp, one minute:
    public readonly mcpRateWindowMs = 60000;

    // body limit for POST /mcp (content is up to 1 MB, JSON escaping can grow it several times):
    public readonly mcpBodyLimit = "4mb";

    // the scraper sends up to 5 MB per request (AD-15):
    public readonly ingestBodyLimit = "6mb";

    // EmbeddingGemma 2 accepts far more, but 6,000 characters (~1,500 tokens) keeps chunks focused (AD-9):
    public readonly docChunkMaxChars = 6000;

    // the scraper sends at most 50 pages per request (AD-15):
    public readonly ingestMaxPages = 50;

    // wait when the embed queue is empty:
    public readonly embedWorkerIdleMs = 5000;

    // wait after a failed embed before retrying:
    public readonly embedWorkerErrorMs = 30000;

    // docs search: results returned when no limit is given, and the most a caller may ask for:
    public readonly docSearchDefaultLimit = 8;
    public readonly docSearchMaxLimit = 20;

    // each search side returns its top 30 before the merge (AD-11):
    public readonly docSearchCandidates = 30;

    // snippet length for a chunk found only by vector search:
    public readonly docSnippetChars = 300;

    // one tool response stays under ~40,000 characters (AD-13):
    public readonly docResponseMaxChars = 40000;

    // pages per list_doc_pages call:
    public readonly docListPageSize = 200;

}

export const appConfig = new AppConfig();
