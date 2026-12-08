import type { DatabaseSync } from 'node:sqlite';

import type { Family } from '../types.js';
import { childPrefix } from '../core/family.js';

/**
 * Shared SQL helpers for the bili index.
 *
 * `substr(column, 1, n) = prefix` instead of `LIKE`: session ids may contain
 * `_`, which is a LIKE wildcard, and an escaped pattern is one typo away from a
 * `%` that matches every row in the table.
 */
export function familyClause(column: string): string {
  return `(${column} = ? OR substr(${column}, 1, ?) = ?)`;
}

export function familyArgs(family: Family): [string, number, string] {
  const prefix = childPrefix(family.id);
  return [family.id, prefix.length, prefix];
}

export type Sql = DatabaseSync;

export interface ColumnInfo {
  name: string;
}

export function tableColumns(db: Sql, table: string): string[] {
  try {
    return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name?: unknown }>)
      .map((row) => row.name)
      .filter((name): name is string => typeof name === 'string');
  } catch {
    return [];
  }
}

export function hasTable(db: Sql, table: string): boolean {
  try {
    const row = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    return row !== undefined;
  } catch {
    return false;
  }
}

/** Tables the purge deletes from, in the order bili itself uses. */
export const DELETE_TABLES = [
  'messages',
  'message_media',
  'refs',
  'blocks',
  'dead_refs',
  'checkpoints',
  'ccr_entries',
  'session_ext',
  'conversations',
  'sessions',
  // bili 0.1.218+ (#6785): reaped-block contents and CompressionState fields
  // moved out of the sessions row into their own tables.
  'orphan_blocks',
  'state_fields',
] as const;

/**
 * bili 0.1.219's own `deleteSession` also clears these, and skipping them leaves
 * rows that nothing else will ever collect:
 *   - `l1_world` is keyed by `ledger_id` (the value is the session id)
 *   - `egress_*` holds per-session proxy state (`deleteEgressOps`)
 */
export const LEDGER_KEYED_TABLES = ['l1_world'] as const;

export const EGRESS_TABLES = [
  'egress_usage',
  'egress_state',
  'egress_flow',
  'egress_debug',
  'egress_block_state',
  'egress_block_flow',
] as const;

export interface TableTarget {
  table: string;
  column: string;
}

/** Every table a family purge must clear, with the column that keys it. */
export const FAMILY_TABLES: readonly TableTarget[] = [
  ...DELETE_TABLES.map((table) => ({ table, column: 'session_id' })),
  ...LEDGER_KEYED_TABLES.map((table) => ({ table, column: 'ledger_id' })),
  ...EGRESS_TABLES.map((table) => ({ table, column: 'session_id' })),
];

/** Content references a session family holds, mirroring bili's deleteSession. */
export const CONTENT_SOURCES = [
  { table: 'messages', column: 'content_hash' },
  { table: 'message_media', column: 'media_hash' },
  { table: 'blocks', column: 'summary_hash' },
  { table: 'blocks', column: 'one_hash' },
  { table: 'ccr_entries', column: 'content_hash' },
  // bili 0.1.218+ keeps the pre-compression blob in `orig_hash`; releasing only
  // `content_hash` pins it at refcount > 0 forever.
  { table: 'ccr_entries', column: 'orig_hash' },
  { table: 'checkpoints', column: 'state_hash' },
] as const;
