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

    public async updateEntry(id: string, patch: { title?: string, description?: string, content?: string, tags?: string[] }): Promise<EntryModel> {

        // at least one field must be given:
        if (patch.title === undefined && patch.description === undefined && patch.content === undefined && patch.tags === undefined) {
            throw new ClientError(StatusCode.UnprocessableContent, "Give at least one of title, description, content, tags.");
        }

        // load the current entry (404 if unknown or deleted):
        const current = this.getEntry(id);

        // build the new state: the given fields override the current values:
        const next = {
            title: patch.title ?? current.title,
            description: patch.description ?? current.description,
            content: patch.content ?? current.content
        };

        // validate the new state:
        new EntryModel({ ...current, ...next } as EntryModel).validate();

        // resolve the tags (unknown tags fail here, before any embedding):
        const tags = this.tagService.resolveTags(patch.tags ?? current.tags);

        // take only the names:
        const tagNames = tags.map(t => t.name);

        // embed the new state before any write:
        const vector = await this.embedder.embedDocument(next.title, next.description, tagNames);

        this.dal.transaction(() => {

            // re-read the version, another update may have committed while we were embedding:
            const row = this.dal.executeGet("select current_version from entries where id = ? and deleted_at is null", [id]);

            // the entry may have been deleted meanwhile (throws, so the transaction rolls back):
            if (!row) {
                throw new ClientError(StatusCode.NotFound, `ID: ${id} not founded use search_entries to find entries`);
            }

            // the next version number:
            const newVersion = row.current_version + 1;

            // update the entries row:
            this.dal.executeRun(
                "update entries set title = ?, description = ?, content = ?, current_version = ?, updated_at = datetime('now') where id = ?",
                [next.title, next.description, next.content, newVersion, id]
            );

            // replace the entry_tags rows:
            this.dal.executeRun("delete from entry_tags where entry_id = ?", [id]);
            for (const tag of tags) {
                this.dal.executeRun(
                    "insert into entry_tags (entry_id, tag_id) values (?,?)",
                    [id, tag.id]
                );
            };

            // insert the snapshot of the new version:
            this.dal.executeRun(
                "insert into entry_versions (entry_id, version, title, description, content, tags_snapshot) values (?,?,?,?,?,?)",
                [id, newVersion, next.title, next.description, next.content, JSON.stringify(tagNames)]
            );

            // replace the vector:
            this.dal.executeRun("delete from entry_vectors where entry_id = ?", [id]);
            this.dal.executeRun(
                "insert into entry_vectors (entry_id, embedding) values (?, ?)",
                [id, vector]
            );

        });

        return this.getEntry(id);
    }

    public listVersions(id: string): { version: number, title: string, created_at: string }[] {

        // the entry must exist and not be deleted (throws 404):
        this.getEntry(id);

        // all versions, newest first:
        return this.dal.executeAll(
            "select version, title, created_at from entry_versions where entry_id = ? order by version desc", [id]
        );
    }

    public getVersion(id: string, version: number): { id: string, version: number, title: string, description: string, content: string, tags: string[], created_at: string } {

        // validate the version number:
        if (!Number.isInteger(version) || version < 1) {
            throw new ClientError(StatusCode.UnprocessableContent, "version is an integer of 1 or more.");
        }

        // the entry must exist and not be deleted (throws 404):
        this.getEntry(id);

        // get the snapshot:
        const snap = this.dal.executeGet(
            "select version, title, description, content, tags_snapshot, created_at from entry_versions where entry_id = ? and version = ?",
            [id, version]
        );

        // throw if the snapshot is missing:
        if (!snap) {
            throw new ClientError(StatusCode.NotFound, `Version ${version} of entry ${id} not found. Use list_versions to see its versions.`);
        }

        // return the snapshot with tags as an array:
        return {
            id,
            version: snap.version,
            title: snap.title,
            description: snap.description,
            content: snap.content,
            tags: JSON.parse(snap.tags_snapshot),
            created_at: snap.created_at
        };
    }

    public async restoreVersion(id: string, version: number): Promise<EntryModel> {

        // read the old version (validates id and version):
        const snap = this.getVersion(id, version);

        // save it as a new version (history is kept):
        return this.updateEntry(id, { title: snap.title, description: snap.description, content: snap.content, tags: snap.tags });
    }

    public deleteEntry(id: string): { id: string, deleted: true } {

        // the entry must exist and not be deleted (throws 404):
        this.getEntry(id);

        this.dal.transaction(() => {

            // soft delete: set deleted_at, the row and its versions stay in the DB:
            this.dal.executeRun("update entries set deleted_at = datetime('now') where id = ? and deleted_at is null", [id]);

            // remove the vector, so the entry can never be found by search:
            this.dal.executeRun("delete from entry_vectors where entry_id = ?", [id]);

        });

        return { id, deleted: true };
    }

    public listEntries(tag?: string): { id: string, title: string, description: string, tags: string[], current_version: number, updated_at: string }[] {

        // resolve the tag first, so an unknown tag fails with 422:
        const resolvedTag: TagModel | undefined = tag ? this.tagService.resolveTags([tag])[0] : undefined;

        // get the entries, newest change first, optionally only those with the tag:
        const rows: { id: string, title: string, description: string, current_version: number, updated_at: string }[] = resolvedTag ? this.dal.executeAll(
            "select id, title, description, current_version, updated_at from entries where deleted_at is null and id in (select et.entry_id from entry_tags et join tags t on t.id = et.tag_id where t.name = ?) order by updated_at desc, title",
            [resolvedTag.name]
        ) : this.dal.executeAll(
            "select id, title, description, current_version, updated_at from entries where deleted_at is null order by updated_at desc, title"
        );

        // add the tag names of each entry:
        return rows.map(row => ({
            id: row.id,
            title: row.title,
            description: row.description,
            tags: this.getTagNames(row.id),
            current_version: row.current_version,
            updated_at: row.updated_at
        }));
    }

    // get tag names by entry id:
    private getTagNames(entryId: string): string[] {
        return this.dal.executeAll(
            "select t.name from tags t join entry_tags et on et.tag_id = t.id where et.entry_id = ? order by t.name", [entryId]
        ).map(t => t.name);
    }
    
}

export const entryService = new EntryService(dal, tagService, embeddingService);