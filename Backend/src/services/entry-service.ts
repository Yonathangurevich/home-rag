import { randomUUID } from "node:crypto";
import { ClientError } from "../models/client-error";
import { EntryModel } from "../models/entry-model";
import { StatusCode } from "../models/enums";
import { Dal, dal } from "../utils/dal";
import { EmbeddingService, embeddingService } from "./embedding-service";
import { TagService, tagService } from "./tag-service";

export class EntryService {

    private dal: Dal;
    private tagService: TagService;
    private embedder: Pick<EmbeddingService, "embedDocument">;
    
    public constructor(dal: Dal, tagService: TagService, embedder: Pick<EmbeddingService, "embedDocument">) {
        this.dal = dal;
        this.tagService = tagService;
        this.embedder = embedder;
    }

    public async saveEntry(input: { title: string, description: string, content: string, tags: string[]}): Promise<EntryModel> {
        
        // build a model and validate it:
        const id = randomUUID();
        new EntryModel({ ...input, id } as EntryModel).validate();
        
        // resolve the tags:
        const tags = this.tagService.resolveTags(input.tags);
        
        // take only the names:
        const tagNames = tags.map(t => t.name);

        // embed the input document:
        const vector = await this.embedder.embedDocument(input.title, input.description, tagNames);

        this.dal.transaction(() => {
            
            // insert the entries (not embed):
            this.dal.executeRun(
                "insert into entries (id, title, description, content) values (?,?,?,?)",
                [id, input.title, input.description, input.content]
            );

            // insert the entry_tags for each tag:
            for (const tag of tags) {
                this.dal.executeRun(
                    "insert into entry_tags (entry_id, tag_id) values (?,?)",
                    [id, tag.id]
                );
            };

            // insert into entry_versions:
            this.dal.executeRun(
                "insert into entry_versions (entry_id, version, title, description, content, tags_snapshot) values (?,?,?,?,?,?)",
                [id, 1, input.title, input.description, input.content, JSON.stringify(tagNames)]
            );

            // insert the vectors:
            this.dal.executeRun(
                "insert into entry_vectors (entry_id, embedding) values (?, ?)",
                [id, vector]
            );

        });

        const row = this.dal.executeGet("select * from entries where id = ?", [id]);
        return { ...row, tags: tagNames} as EntryModel;
    }

    public getEntry(id: string): EntryModel {
        
        // get the entry:
        const entry = this.dal.executeGet("select * from entries where id = ? and deleted_at is null", [id]);

        // throw if not founded:
        if (!entry) {
            throw new ClientError(StatusCode.NotFound, `ID: ${id} not founded use search_entries to find entries`);
        }

        // get all tag names for the entry
        const tags: string[] = this.dal.executeAll(`select t.name from tags t join entry_tags et on et.tag_id = t.id where et.entry_id = ? order by t.name`, [entry.id]).map(t => t.name);

        // return the full entry:
        return { ...entry, tags } as EntryModel;

    }

}

export const entryService = new EntryService(dal, tagService, embeddingService);