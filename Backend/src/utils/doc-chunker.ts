import { DocBlockModel, DocPageModel } from "../models/doc-page-model";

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

    // the only place a chunk is built (size splitting will go here):
    private buildChunks(section: DocSection): Omit<DocChunkModel, "ordinal">[] {
        const content = section.blocks
            .map(block => this.renderBlock(block))
            .join("\n\n");

        return [{ heading: section.heading, content }];
    }

    // turn one block into markdown text:
    private renderBlock(block: DocBlockModel): string {

        // code stays fenced so its language is kept:
        if (block.type === "code") {
            return "```" + (block.language ?? "") + "\n" + block.text + "\n```";
        }

        // deeper headings stay in the section as markdown headings:
        if (block.type === "heading") {
            return "#".repeat(block.level!) + " " + block.text;
        }

        // paragraphs, lists and tables are kept as they are:
        return block.text;
    }
}

export const docChunker = new DocChunker();
