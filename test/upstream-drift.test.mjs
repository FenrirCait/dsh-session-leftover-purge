// Contract tests for the 2026-12 upstream drift: bili 0.1.218+ tables, the
// retired projcache layout, dsh-context's in-memory shard cache, and the new
// cost-meter backup naming.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { BiliAdapter } from '../lib/adapters/bili.js';
import { ArchiveProjcacheAdapter } from '../lib/adapters/archive-projcache.js';
import { DshContextAdapter, replayPendingDshContext } from '../lib/adapters/dsh-context.js';
import { CostMeterAdapter } from '../lib/adapters/cost-meter.js';
import { DEFAULTS } from '../lib/config.js';

const SESSION = 'session-11111111-2222-3333-4444-555555555555';
const OTHER = 'session-99999999-8888-7777-6666-555555555555';
const QUIET = { info() {}, warn() {} };

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-drift-${prefix}-`));
}

test('bili 0.1.218+ tables are purged and orig_hash releases its blob', async () => {
  const root = tmp('bili');
  const biliRoot = path.join(root, 'bili');
  fs.mkdirSync(path.join(biliRoot, 'anthropic'), { recursive: true });
  const db = new DatabaseSync(path.join(biliRoot, 'index.db'));
  db.exec(`
    CREATE TABLE content (hash TEXT PRIMARY KEY, refcount INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE sessions (session_id TEXT PRIMARY KEY);
    CREATE TABLE messages (session_id TEXT, seq INTEGER, content_hash TEXT);
    CREATE TABLE message_media (session_id TEXT, seq INTEGER, media_hash TEXT);
    CREATE TABLE blocks (block_id TEXT, session_id TEXT, summary_hash TEXT, one_hash TEXT);
    CREATE TABLE refs (session_id TEXT, ord INTEGER, raw_id TEXT);
    CREATE TABLE dead_refs (session_id TEXT, ord INTEGER, ref TEXT);
    CREATE TABLE ccr_entries (session_id TEXT, ord INTEGER, ccr_key TEXT, content_hash TEXT, orig_hash TEXT);
    CREATE TABLE checkpoints (cp_id TEXT, session_id TEXT, pinned INTEGER DEFAULT 0, state_hash TEXT);
    CREATE TABLE session_ext (session_id TEXT, key TEXT);
    CREATE TABLE conversations (namespace TEXT, conversation_id TEXT, session_id TEXT);
    CREATE TABLE orphan_blocks (session_id TEXT, block_id TEXT, one_json TEXT, full_json TEXT);
    CREATE TABLE state_fields (session_id TEXT, field TEXT, value_json TEXT);
    CREATE TABLE l1_world (sess_raw TEXT, ledger_id TEXT);
    CREATE TABLE egress_usage (session_id TEXT, op_seq INTEGER);
    CREATE TABLE egress_state (session_id TEXT, k TEXT);
    CREATE TABLE kv_store (namespace TEXT, key TEXT, value_json TEXT, updated_at INTEGER);
  `);
  db.prepare('INSERT INTO content VALUES (?, ?)').run('hash-ccr', 1);
  db.prepare('INSERT INTO content VALUES (?, ?)').run('hash-orig', 1);
  db.prepare('INSERT INTO sessions VALUES (?)').run(SESSION);
  db.prepare('INSERT INTO ccr_entries VALUES (?, ?, ?, ?, ?)').run(SESSION, 0, 'k', 'hash-ccr', 'hash-orig');
  db.prepare('INSERT INTO orphan_blocks VALUES (?, ?, ?, ?)').run(SESSION, 'b1', '{}', '{}');
  db.prepare('INSERT INTO state_fields VALUES (?, ?, ?)').run(SESSION, 'f', '{}');
  db.prepare('INSERT INTO l1_world VALUES (?, ?)').run('raw-1', SESSION);
  db.prepare('INSERT INTO egress_usage VALUES (?, ?)').run(SESSION, 1);
  db.prepare('INSERT INTO egress_state VALUES (?, ?)').run(SESSION, 'x');
  db.close();

  const adapter = new BiliAdapter({ root: biliRoot });
  const family = { id: SESSION, children: [] };
  const cfg = { ...DEFAULTS, biliJson: false, biliIndexDb: true };
  const plan = await adapter.plan(family, cfg);
  assert.equal(plan.writes, 1);
  const result = await adapter.apply(plan, { cfg, dryRun: false, batchDir: path.join(root, 'batch'), logger: QUIET });
  assert.equal(result.outcomes[0].status, 'done');

  const check = new DatabaseSync(path.join(biliRoot, 'index.db'));
  const count = (table, column) => check.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(SESSION).n;
  for (const table of ['orphan_blocks', 'state_fields', 'egress_usage', 'egress_state', 'ccr_entries']) {
    assert.equal(count(table, 'session_id'), 0, `${table} still holds rows`);
  }
  assert.equal(count('l1_world', 'ledger_id'), 0, 'l1_world is keyed by ledger_id');
  assert.equal(check.prepare('SELECT COUNT(*) AS n FROM content').get().n, 0, 'both ccr hashes were released');
  check.close();
});

test('the projcache adapter reports the legacy layout but never deletes', async () => {
  const root = tmp('proj');
  const projRoot = path.join(root, 'session_projcache');
  fs.mkdirSync(path.join(projRoot, 'sessions'), { recursive: true });
  const file = path.join(projRoot, 'sessions', `${SESSION}.json`);
  fs.writeFileSync(file, '{}');

  const adapter = new ArchiveProjcacheAdapter({ root: projRoot });
  const cfg = { ...DEFAULTS, archiveProjcache: true };
  const plan = await adapter.plan({ id: SESSION, children: [] }, cfg);
  assert.equal(plan.writes, 0);
  assert.ok(plan.items.every((item) => item.reportOnly === true));
  assert.match(plan.notes.join(' '), /legacy projcache/);

  const result = await adapter.apply(plan, { cfg, dryRun: false, batchDir: path.join(root, 'batch'), logger: QUIET });
  assert.ok(result.outcomes.every((outcome) => outcome.status === 'reported'));
  assert.equal(fs.existsSync(file), true, 'legacy file must survive');

  const verify = await adapter.verify({ id: SESSION, children: [] });
  assert.equal(verify.ok, true);
});

test('a dsh-context removal is replayed after its in-memory cache rewrites the shard', async () => {
  const root = tmp('ctx');
  const shardDir = path.join(root, 'overview-cache.v3');
  fs.mkdirSync(shardDir, { recursive: true });
  const shard = path.join(shardDir, 'shard-00.json');
  const entry = {
    materialization: { signature: `a\u0000${SESSION}\u0000b` },
    identity: { path: `C:\\dsh\\sessions\\w\\${SESSION}\\session.v4.jsonl.zstd` },
  };
  const writeShard = (sessions) => fs.writeFileSync(shard, JSON.stringify({ format: 3, savedAt: 1, sessions }));

  writeShard([entry]);
  const adapter = new DshContextAdapter({ root });
  const cfg = { ...DEFAULTS, dshContextCache: true };
  const plan = await adapter.plan({ id: SESSION, children: [] }, cfg);
  assert.equal(plan.writes, 1);
  await adapter.apply(plan, { cfg, dryRun: false, batchDir: path.join(root, 'batch'), logger: QUIET });
  assert.deepEqual(JSON.parse(fs.readFileSync(shard, 'utf8')).sessions, []);
  assert.equal(fs.existsSync(path.join(shardDir, '.purge-pending.json')), true);

  // dsh-context flushes its stale in-memory view back.
  writeShard([entry]);
  assert.equal(replayPendingDshContext(root), 'applied');
  assert.deepEqual(JSON.parse(fs.readFileSync(shard, 'utf8')).sessions, []);
  assert.equal(fs.existsSync(path.join(shardDir, '.purge-pending.json')), false);
});

test('the cost-meter report counts restore-day snapshots too', async () => {
  const root = tmp('cm');
  const home = path.join(root, 'home');
  const cm = path.join(home, 'storages', 'cost-meter');
  fs.mkdirSync(cm, { recursive: true });
  process.env.DSH_HOME = home;
  fs.writeFileSync(
    path.join(cm, 'ledger.json'),
    JSON.stringify({ version: 1, days: { '2026-12-01': { date: '2026-12-01', sessions: [] } } }),
  );
  fs.writeFileSync(path.join(cm, 'ledger.json.before-restore-day-abc.json'), '{}');

  const adapter = new CostMeterAdapter();
  const plan = await adapter.plan({ id: SESSION, children: [] }, { ...DEFAULTS, costMeterReportBackups: true });
  assert.match(plan.notes.join(' '), /1 cost-meter backup/);
});
