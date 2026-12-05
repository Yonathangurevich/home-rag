import { DocBlockModel, DocPageModel } from "../models/doc-page-model";
import { appConfig } from "./app-config";

export type DocChunkModel = { ordinal: number; heading: string; content: string };

// a section is the blocks under one heading (level <= 2), or the blocks before the first one:
type DocSection = { heading: string; blocks: DocBlockModel[] };

class DocChunker {

    // split a page into chunks, one per section with a body:
    public chunkPage(page: DocPageModel): DocChunkModel[] {

        // blocks before the first level <= 2 heading go under the page title:
        const sections: DocSection[] = [{ heading: page.title, blocks: [] }];

        for (const block of page.blocks) {
            if (block.type === "heading" && block.level! <= 2) {
                sections.push({ heading: block.text.trim(), blocks: [] });
            } else {
                sections[sections.length - 1].blocks.push(block);
            }
        }

        // build chunks from the sections that have a body, numbering the kept chunks from 0:
        const chunks: DocChunkModel[] = [];
        for (const section of sections) {
            if (section.blocks.length === 0) {
                continue;
            }
            for (const chunk of this.buildChunks(section)) {
                chunks.push({ ordinal: chunks.length, ...chunk });
            }
        }

        return chunks;
    }

    // pack the section's blocks into chunks of at most docChunkMaxChars, splitting any block too large alone:
    private buildChunks(section: DocSection): Omit<DocChunkModel, "ordinal">[] {
        const max = appConfig.docChunkMaxChars;
        const contents: string[] = [];
        let current: string | null = null; // the chunk being packed, null when none is open

        for (const block of section.blocks) {
            const rendered = this.renderBlock(block);

            // an oversized block is split on its own, and its pieces are chunks of their own:
            if (rendered.length > max) {
                if (current !== null) {
                    contents.push(current);
                }
                current = null;
                contents.push(...this.splitBlock(block, rendered, max));
                continue;
            }

            // a block that fits joins the open chunk while the chunk stays within max, otherwise it starts a new one:
            if (current !== null && current.length + 2 + rendered.length <= max) {
                current += "\n\n" + rendered;
            } else {
                if (current !== null) {
                    contents.push(current);
                }
                current = rendered;
            }
        }

        if (current !== null) {
            contents.push(current);
        }

        return contents.map(content => ({ heading: section.heading, content }));
    }

    // cut an oversized block into pieces of at most max characters:
    private splitBlock(block: DocBlockModel, rendered: string, max: number): string[] {

        // a code block is split from its raw text, so every piece gets its own fence:
        if (block.type === "code") {
            const limit = max - this.fenceCode(block.language, "").length;
            return this.splitLines(block.text, limit).map(piece => this.fenceCode(block.language, piece));
        }

        return this.splitLines(rendered, max);
    }

    // pack whole lines into pieces of at most limit characters, cutting a single line that is longer than limit:
    private splitLines(text: string, limit: number): string[] {
        const pieces: string[] = [];
        let current: string | null = null; // the piece being packed, null when none is open

        for (const line of text.split("\n")) {

            // last resort: a line longer than the limit is cut into slices of its own:
            if (line.length > limit) {
                if (current !== null) {
                    pieces.push(current);
                }
                current = null;
                for (let i = 0; i < line.length; i += limit) {
                    pieces.push(line.slice(i, i + limit));
                }
            } else if (current !== null && current.length + 1 + line.length <= limit) {
                current += "\n" + line;
            } else {
                if (current !== null) {
                    pieces.push(current);
                }
                current = line;
            }
        }

        if (current !== null) {
            pieces.push(current);
        }

        // no piece starts or ends with a newline, and no piece is blank:
        return pieces
            .map(piece => piece.replace(/^\n+|\n+$/g, ""))
            .filter(piece => piece.trim() !== "");
    }

    // turn one block into markdown text:
    private renderBlock(block: DocBlockModel): string {

        // code stays fenced so its language is kept:
        if (block.type === "code") {
            return this.fenceCode(block.language, block.text);
        }

        // deeper headings stay in the section as markdown headings:
        if (block.type === "heading") {
            return "#".repeat(block.level!) + " " + block.text;
        }

        // paragraphs, lists and tables are kept as they are:
        return block.text;
    }

    // wrap text in a code fence with its language:
    private fenceCode(language: string | undefined, text: string): string {
        return "```" + (language ?? "") + "\n" + text + "\n```";
    }
}

export const docChunker = new DocChunker();
