import type { Adapter, AdapterPlan, AdapterResult, ApplyOptions, Family, PluginConfig, Probe, VerifyResult } from '../types.js';
export declare class DshContextAdapter implements Adapter {
    private readonly deps;
    readonly id: "dsh-context";
    constructor(deps?: {
        root?: string;
    });
    private root;
    probe(): Promise<Probe>;
    plan(family: Family, cfg: PluginConfig): Promise<AdapterPlan>;
    apply(plan: AdapterPlan, opts: ApplyOptions): Promise<AdapterResult>;
    /**
     * Rewrite one shard: back up the original into `batchDir/cache/`, drop the
     * family's entries, refresh `savedAt`, then atomically tmp + rename.
     */
    private rewriteShard;
    /**
     * Remember the family for the next boot. Only ids are stored: the replay
     * re-derives what to drop from the shards, so a stale marker can never
     * resurrect anything.
     */
    private markPending;
    verify(family: Family): Promise<VerifyResult>;
}
/**
 * Re-apply a dsh-context cache removal at start, before the plugin has loaded
 * the shards into memory. Synchronous: the marker is small (ids only) and the
 * shards are a few hundred KB, and it must finish before dsh-context's own
 * 2 s-debounced flush can write its stale view back (see PENDING_FILE).
 */
export declare function replayPendingDshContext(root?: string): string;
