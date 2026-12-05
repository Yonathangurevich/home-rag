import z from "zod";
import { ClientError } from "./client-error";
import { StatusCode } from "./enums";

const DocBlockSchema = z.object({
    type: z.enum(["paragraph", "heading", "list", "table", "code"], { error: "unknown block type." }),
    level: z.number().optional(),
    language: z.string().optional(),
    text: z.string()
        .refine(v => v.trim() !== "", "block text is required.")
})
    .refine(
        b => b.type !== "heading" || (Number.isInteger(b.level) && b.level! >= 1 && b.level! <= 6),
        { error: "heading needs a level from 1 to 6.", path: ["level"] }
    );

const DocPageModelSchema = z.object({
    title: z.string()
        .refine(v => v.trim() !== "", "title is required.")
        .max(300, "title is too long (max 300 characters)."),
    slug: z.string()
        .refine(v => v.trim() !== "", "slug is required.")
        .max(200, "slug is too long (max 200 characters).")
        .regex(/^[a-z0-9][a-z0-9._-]*$/, "slug may only contain a-z, 0-9, '.', '_' and '-'."),
    url: z.string()
        .refine(v => {
            try {
                const protocol = new URL(v).protocol;
                return protocol === "http:" || protocol === "https:";
            } catch {
                return false;
            }
        }, "url must be an http(s) URL."),
    scrapedAt: z.iso.datetime({ error: "scrapedAt must be an ISO date-time." }),
    blocks: z.array(DocBlockSchema)
        .min(1, "page has no blocks.")
        .max(5000, "page has too many blocks (max 5000).")
});

type IDocPageModel = z.infer<typeof DocPageModelSchema>;

export type DocBlockModel = {
    type: "paragraph" | "heading" | "list" | "table" | "code";
    level?: number;
    language?: string;
    text: string;
};

export class DocPageModel implements IDocPageModel {

    public title: string;
    public slug: string;
    public url: string;
    public scrapedAt: string;
    public blocks: DocBlockModel[];

    public constructor(page: DocPageModel) {
        this.title = page.title;
        this.slug = page.slug;
        this.url = page.url;
        this.scrapedAt = page.scrapedAt;
        this.blocks = page.blocks;
    }

    public validate(): void {
        const result = DocPageModelSchema.safeParse(this);
        if (!result.success) {
            const issue = result.error.issues[0];
            const index = issue.path[1];
            const isBlockIssue = issue.path[0] === "blocks" && typeof index === "number";
            const message = isBlockIssue ? `blocks[${index}]: ${issue.message}` : issue.message;
            throw new ClientError(StatusCode.UnprocessableContent, message);
        }
    }
}
