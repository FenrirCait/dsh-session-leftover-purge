import type { DatabaseSync } from 'node:sqlite';
import type { Family } from '../types.js';
/**
 * Shared SQL helpers for the bili index.
 *
 * `substr(column, 1, n) = prefix` instead of `LIKE`: session ids may contain
 * `_`, which is a LIKE wildcard, and an escaped pattern is one typo away from a
 * `%` that matches every row in the table.
 */
export declare function familyClause(column: string): string;
export declare function familyArgs(family: Family): [string, number, string];
export type Sql = DatabaseSync;
export interface ColumnInfo {
    name: string;
}
export declare function tableColumns(db: Sql, table: string): string[];
export declare function hasTable(db: Sql, table: string): boolean;
/** Tables the purge deletes from, in the order bili itself uses. */
export declare const DELETE_TABLES: readonly ["messages", "message_media", "refs", "blocks", "dead_refs", "checkpoints", "ccr_entries", "session_ext", "conversations", "sessions", "orphan_blocks", "state_fields"];
/**
 * bili 0.1.219's own `deleteSession` also clears these, and skipping them leaves
 * rows that nothing else will ever collect:
 *   - `l1_world` is keyed by `ledger_id` (the value is the session id)
 *   - `egress_*` holds per-session proxy state (`deleteEgressOps`)
 */
export declare const LEDGER_KEYED_TABLES: readonly ["l1_world"];
export declare const EGRESS_TABLES: readonly ["egress_usage", "egress_state", "egress_flow", "egress_debug", "egress_block_state", "egress_block_flow"];
export interface TableTarget {
    table: string;
    column: string;
}
/** Every table a family purge must clear, with the column that keys it. */
export declare const FAMILY_TABLES: readonly TableTarget[];
/** Content references a session family holds, mirroring bili's deleteSession. */
export declare const CONTENT_SOURCES: readonly [{
    readonly table: "messages";
    readonly column: "content_hash";
}, {
    readonly table: "message_media";
    readonly column: "media_hash";
}, {
    readonly table: "blocks";
    readonly column: "summary_hash";
}, {
    readonly table: "blocks";
    readonly column: "one_hash";
}, {
    readonly table: "ccr_entries";
    readonly column: "content_hash";
}, {
    readonly table: "ccr_entries";
    readonly column: "orig_hash";
}, {
    readonly table: "checkpoints";
    readonly column: "state_hash";
}];
