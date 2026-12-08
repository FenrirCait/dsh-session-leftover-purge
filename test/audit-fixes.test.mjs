// Regression tests for the independent audit of 2.2.0 (F1, F3, F4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { replayPendingDshContext } from '../lib/adapters/dsh-context.js';
import { openIndex, purgeFamily } from '../lib/adapters/bili-index.js';
import { planGhostKv } from '../lib/adapters/bili-kv.js';

const PARENT = 'session-11111111-2222-3333-4444-555555555555';
const CHILD = `${PARENT}|sub:abcdef123456`;
const OTHER = 'session-99999999-8888-7777-6666-555555555555';

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-audit-${prefix}-`));
}

test('F1: an unreadable shard keeps the pending marker for the next start', () => {
  const root = tmp('ctx');
  const dir = path.join(root, 'overview-cache.v3');
  fs.mkdirSync(dir, { recursive: true });
  const entry = { identity: { path: `C:\\x\\${PARENT}\\session.v4.jsonl.zstd` }, materialization: {} };
  fs.writeFileSync(path.join(dir, 'shard-00.json'), JSON.stringify({ format: 3, savedAt: 1, sessions: [entry] }));
  // A corrupt shard is unreadable to readShard() (JSON.parse fails).
  const broken = path.join(dir, 'shard-01.json');
  fs.writeFileSync(broken, '{"format":3,"sessions":[');
  const marker = path.join(dir, '.purge-pending.json');
  fs.writeFileSync(marker, JSON.stringify({ ids: [PARENT], at: 1 }));

  replayPendingDshContext(root);
  assert.equal(fs.existsSync(marker), true, 'marker must survive an unreadable shard');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'shard-00.json'), 'utf8')).sessions, []);

  // Once the shard is readable again the replay finishes and clears the marker.
  fs.writeFileSync(broken, JSON.stringify({ format: 3, savedAt: 1, sessions: [] }));
  replayPendingDshContext(root);
  assert.equal(fs.existsSync(marker), false);
});

test('F3: a zero-refcount blob still referenced by ccr orig_hash is not collected', async () => {
  const dbFile = path.join(tmp('notin'), 'index.db');
  const db = new DatabaseSync(dbFile);
  db.exec(`
    CREATE TABLE content (hash TEXT PRIMARY KEY, refcount INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE sessions (session_id TEXT PRIMARY KEY);
    CREATE TABLE ccr_entries (session_id TEXT, ord INTEGER, ccr_key TEXT, content_hash TEXT, orig_hash TEXT);
  `);
  db.prepare('INSERT INTO content VALUES (?, ?)').run('hash-orig-only', 0);
  db.prepare('INSERT INTO sessions VALUES (?)').run(OTHER);
  db.prepare('INSERT INTO ccr_entries VALUES (?, ?, ?, ?, ?)').run(OTHER, 0, 'k', 'hash-live', 'hash-orig-only');
  db.close();

  const conn = await openIndex(dbFile);
  assert.ok(conn);
  purgeFamily(conn, { id: PARENT, children: [] }, {});
  const row = conn.prepare('SELECT refcount FROM content WHERE hash = ?').get('hash-orig-only');
  assert.ok(row, 'blob referenced by another session orig_hash must survive');
  conn.close();
});

test('F4: a subagent row still listed by bili keeps its kv binding', () => {
  const dbFile = path.join(tmp('kv'), 'index.db');
  const db = new DatabaseSync(dbFile);
  db.exec('CREATE TABLE sessions (session_id TEXT PRIMARY KEY)');
  db.exec('CREATE TABLE kv_store (namespace TEXT, key TEXT, value_json TEXT, updated_at INTEGER)');
  db.prepare('INSERT INTO kv_store VALUES (?, ?, ?, ?)').run(
    'plugin-conversations',
    'table',
    JSON.stringify({ [CHILD]: { sessionId: CHILD, lastSeen: 1 } }),
    1,
  );
  db.close();

  const conn = new DatabaseSync(dbFile);
  // bili still lists the child row, DSH never lists children at all.
  const scan = planGhostKv(conn, { indexed: new Set([CHILD]), live: new Set([OTHER]) });
  assert.equal(scan.total, 0, 'binding for a row bili still lists is not a ghost');
  conn.close();
});
