import fs from 'node:fs';
import path from 'node:path';
import { inFamily } from '../core/family.js';
import { archiveProjcacheRoot } from '../runtime/paths.js';
/**
 * archive-manager's *legacy* project cache: `<root>/sessions/*.json`, or a flat
 * `<root>/*.json` from even older builds.
 *
 * Since archive-manager 1.5.0 this is dead storage: its `projcache.js` is only a
 * re-export of `@deepseek-ai/dsh-session-projection-cache`, the rows live in a
 * host service, and the delete path calls
 * `ctx.get("sessionProjectionCache").requireTable().delete(sessionId)` itself.
 *
 * So this adapter is **report-only by construction**: it can still show an
 * operator that an abandoned directory exists, but it never deletes from a
 * layout nobody writes any more. The `archiveProjcache` switch is kept for
 * config compatibility and no longer enables writes.
 */
const SESSION_FILE = /^session-[0-9a-zA-Z._-]+\.json$/;
/** The session id a file is keyed by, or undefined when it is not session-keyed. */
function sessionIdOf(file) {
    const base = path.basename(file);
    if (!SESSION_FILE.test(base))
        return undefined;
    return base.slice(0, -'.json'.length);
}
/**
 * Discover candidate files. The real layout nests them under `<root>/sessions/`;
 * if that directory is absent, fall back to `<root>/*.json` so a flatter future
 * layout is not silently missed.
 */
function listSessionFiles(root) {
    const candidates = [path.join(root, 'sessions'), root];
    for (const dir of candidates) {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            continue;
        }
        const files = entries
            .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
            .map((entry) => path.join(dir, entry.name));
        if (files.length > 0)
            return files.sort();
    }
    return [];
}
export class ArchiveProjcacheAdapter {
    deps;
    id = 'archive-projcache';
    constructor(deps = {}) {
        this.deps = deps;
    }
    root() {
        return this.deps.root ?? archiveProjcacheRoot();
    }
    async probe() {
        const root = this.root();
        const files = listSessionFiles(root);
        const keyed = files.filter((file) => sessionIdOf(file) !== undefined).length;
        const unkeyed = files.length - keyed;
        const capabilities = [];
        if (keyed > 0)
            capabilities.push(`sessionKeyed:${keyed}`);
        if (unkeyed > 0)
            capabilities.push(`unkeyed:${unkeyed}`);
        return {
            // Advertised only so the boot report can mention an abandoned directory.
            available: keyed > 0,
            root,
            evidence: `${keyed} session-keyed file(s), ${unkeyed} unkeyed file(s) under ${root} (legacy layout; archive-manager >=1.5 manages its own cache)`,
            capabilities,
        };
    }
    async plan(family, cfg) {
        const items = [];
        const notes = [];
        const files = listSessionFiles(this.root());
        for (const file of files) {
            const id = sessionIdOf(file);
            if (id === undefined || !inFamily(id, family.id))
                continue;
            let bytes = 0;
            try {
                bytes = fs.statSync(file).size;
            }
            catch {
                /* size is informational only */
            }
            items.push({
                key: `cache-entry:${file}`,
                kind: 'cache-entry',
                target: file,
                bytes,
                risk: 'low',
                reportOnly: true,
            });
        }
        void cfg;
        if (items.length > 0) {
            notes.push(`${items.length} legacy projcache file(s) reported only — archive-manager >=1.5.0 deletes its cache ` +
                'through the sessionProjectionCache service, so this plugin no longer writes here');
        }
        const unkeyed = files.filter((file) => sessionIdOf(file) === undefined).length;
        if (unkeyed > 0)
            notes.push(`${unkeyed} projcache file(s) not session-keyed — left untouched`);
        return { adapter: this.id, family, items, notes, writes: 0 };
    }
    async apply(plan) {
        return { adapter: this.id, outcomes: plan.items.map((item) => ({ key: item.key, status: 'reported' })) };
    }
    async verify(family) {
        const remaining = [];
        for (const file of listSessionFiles(this.root())) {
            const id = sessionIdOf(file);
            if (id === undefined || !inFamily(id, family.id))
                continue;
            remaining.push({ key: `cache-entry:${file}`, kind: 'cache-entry', target: file, risk: 'low' });
        }
        return {
            adapter: this.id,
            // Nothing is expected to be removed here any more: a leftover legacy file
            // is reported, not a failure.
            ok: true,
            remaining,
            evidence: `legacy projcache=${remaining.length} (report only)`,
        };
    }
}
