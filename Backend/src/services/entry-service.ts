import { randomUUID } from "node:crypto";
import { ClientError } from "../models/client-error";
import { EntryModel } from "../models/entry-model";
import { StatusCode } from "../models/enums";
import { Dal, dal } from "../utils/dal";
import { EmbeddingService, embeddingService } from "./embedding-service";
import { TagService, tagService } from "./tag-service";
import { TagModel } from "../models/tag-model";

type SearchEntryModel = {
    id: string;
    title: string;
    description: string;
    tags: string[];
    score: number;
}

export class EntryService {

    private dal: Dal;
    private tagService: TagService;
    private embedder: Pick<EmbeddingService, "embedDocument" | "embedQuery">;
    
    public constructor(dal: Dal, tagService: TagService, embedder: Pick<EmbeddingService, "embedDocument" | "embedQuery">) {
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

    public async searchEntries(query: string, tag?: string, limit = 5): Promise<SearchEntryModel[]> {
        
        // validate query:
        if (!query.trim()) {
            throw new ClientError(StatusCode.UnprocessableContent, "query is required");
        }

        // validate limit:
        if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
            throw new ClientError(StatusCode.UnprocessableContent, "limit is integer between 1 and 20");
        }
        
        // resolve the tag before embedding, so an unknown tag fails first:
        const resolvedTag: TagModel | undefined = tag ? this.tagService.resolveTags([tag])[0] : undefined;

        // embed the query:
        const vector = await this.embedder.embedQuery(query);


        // KNN search, filtered by tag if given:
        const results: { entry_id: string, distance: number }[] = resolvedTag ? this.dal.executeAll(
            "select entry_id, distance from entry_vectors where embedding match ? and k = ? and entry_id in (select et.entry_id from entry_tags et join tags t on t.id = et.tag_id where t.name = ?)",
            [vector, limit, resolvedTag.name]
        ) : this.dal.executeAll(
            "select entry_id, distance from entry_vectors where embedding match ? and k = ?",
            [vector, limit]
        );
        
        // if empty return empty array:
        if (results.length === 0) {
            return [];
        }
        
        // create placeholder by the size of the results:
        const placeholders = results.map(() => "?").join(", ");
        
        // get metadata for each of the entry_ids:
        const metadata: {id: string, title: string, description: string}[] = this.dal.executeAll(`select id, title, description from entries where id in (${placeholders}) and deleted_at is null`, results.map(i => i.entry_id));
        
        const finalResults: SearchEntryModel[] = [];

        // push final results:
        for (const r of results) {
            const meta = metadata.find(m => m.id === r.entry_id);

            if (!meta) {
                continue;
            }

            finalResults.push({
                id: meta.id,
                title: meta.title,
                description: meta.description,
                tags: this.getTagNames(meta.id),
                score: 1 - r.distance
            });
        }

        // return final results:
        return finalResults;
        
    }

    // get tag names by entry id:
    private getTagNames(entryId: string): string[] {
        return this.dal.executeAll(
            "select t.name from tags t join entry_tags et on et.tag_id = t.id where et.entry_id = ? order by t.name", [entryId]
        ).map(t => t.name);
    }
    
}

export const entryService = new EntryService(dal, tagService, embeddingService);