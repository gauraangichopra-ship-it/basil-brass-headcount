// Where runs are saved. Locally: JSON files in data/. On Vercel (or with STORE=neon): Neon Postgres via DATABASE_URL.
// Local stays on files by default so a laptop server and the deployed desk never work on the same runs at once.
// Writes are queued per run and awaited with flush(), so a serverless request can finish saving before it answers.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { config } from './config.js';

const url = (process.env.DATABASE_URL || '').trim();
const wantDb = process.env.STORE ? process.env.STORE === 'neon' : Boolean(process.env.VERCEL);
const useDb = wantDb && /^postgres(ql)?:\/\//.test(url);
export const storeKind = useDb ? 'neon' : 'file';

let sql = null;
let ready = null;
async function db() {
  if (!sql) sql = neon(url);
  if (!ready) {
    ready = (async () => {
      await sql`CREATE TABLE IF NOT EXISTS bb_runs (id text PRIMARY KEY, doc jsonb NOT NULL, created_at bigint NOT NULL)`;
      await sql`CREATE TABLE IF NOT EXISTS bb_kv (k text PRIMARY KEY, v jsonb NOT NULL)`;
    })().catch((e) => { ready = null; throw e; });
  }
  await ready;
  return sql;
}

// ---------- file fallback ----------
const dataDir = process.env.VERCEL && !config.dataDir.startsWith('/tmp') ? '/tmp/bb-data' : config.dataDir;
const RUN_DIR = path.join(dataDir, 'runs');
const KV_FILE = path.join(dataDir, 'kv.json');
const ensureDir = () => fs.mkdirSync(RUN_DIR, { recursive: true });
const readKvFile = () => { try { return JSON.parse(fs.readFileSync(KV_FILE, 'utf8')); } catch { return {}; } };

// ---------- runs ----------
export async function loadRuns() {
  if (useDb) {
    const s = await db();
    const rows = await s`SELECT doc FROM bb_runs ORDER BY created_at DESC LIMIT 200`;
    return rows.map((r) => r.doc);
  }
  ensureDir();
  const out = [];
  for (const f of fs.readdirSync(RUN_DIR).filter((f) => f.endsWith('.json'))) {
    try { out.push(JSON.parse(fs.readFileSync(path.join(RUN_DIR, f), 'utf8'))); } catch { /* skip broken file */ }
  }
  return out;
}

let readOnly = false;
export const setReadOnly = (v) => { readOnly = v; };

const chains = new Map();
const pending = new Set();
const lastWritten = new Map();

export function saveRun(run) {
  if (readOnly) return;
  const text = JSON.stringify(run);
  if (lastWritten.get(run.id) === text) return; // nothing changed, nothing to write
  lastWritten.set(run.id, text);
  const prev = chains.get(run.id) || Promise.resolve();
  const next = prev.then(async () => {
    if (useDb) {
      const s = await db();
      await s`INSERT INTO bb_runs (id, doc, created_at) VALUES (${run.id}, ${text}::jsonb, ${run.createdAt})
              ON CONFLICT (id) DO UPDATE SET doc = EXCLUDED.doc`;
    } else {
      ensureDir();
      const p = path.join(RUN_DIR, `${run.id}.json`);
      fs.writeFileSync(p + '.tmp', text);
      fs.renameSync(p + '.tmp', p);
    }
  }).catch((e) => console.error(`Saving run ${run.id} failed:`, e.message));
  chains.set(run.id, next);
  pending.add(next);
  next.finally(() => pending.delete(next));
}

// Marks a freshly loaded run as "already saved", so reading it never triggers a write.
export const markClean = (run) => lastWritten.set(run.id, JSON.stringify(run));

export async function removeRun(id) {
  lastWritten.delete(id);
  if (useDb) { const s = await db(); await s`DELETE FROM bb_runs WHERE id = ${id}`; return; }
  const p = path.join(RUN_DIR, `${id}.json`);
  if (fs.existsSync(p)) fs.unlinkSync(p);
}

export async function flush() { while (pending.size) await Promise.all([...pending]); }

// ---------- small key/value store (inbox bookmarks, last poll time) ----------
export async function kvGet(k, fallback = null) {
  if (useDb) { const s = await db(); const r = await s`SELECT v FROM bb_kv WHERE k = ${k}`; return r.length ? r[0].v : fallback; }
  const all = readKvFile();
  return k in all ? all[k] : fallback;
}
export async function kvSet(k, v) {
  if (useDb) { const s = await db(); await s`INSERT INTO bb_kv (k, v) VALUES (${k}, ${JSON.stringify(v)}::jsonb) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`; return; }
  ensureDir();
  const all = readKvFile(); all[k] = v; fs.writeFileSync(KV_FILE, JSON.stringify(all));
}

// ---------- one-at-a-time lock across serverless instances ----------
// Only the request holding the lock may tick runs, read the inbox or change anything.
export async function acquireLock(waitMs = 0, leaseMs = 25000) {
  if (!useDb) return { owner: 'local', release: async () => {} };
  const s = await db();
  const owner = crypto.randomBytes(6).toString('hex');
  const stop = Date.now() + waitMs;
  for (;;) {
    const t = Date.now();
    const v = JSON.stringify({ owner, until: t + leaseMs });
    const r = await s`INSERT INTO bb_kv (k, v) VALUES ('lock', ${v}::jsonb)
                      ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v WHERE (bb_kv.v->>'until')::bigint < ${t}
                      RETURNING k`;
    if (r.length) return { owner, release: async () => { await s`DELETE FROM bb_kv WHERE k = 'lock' AND v->>'owner' = ${owner}`; } };
    if (Date.now() >= stop) return null;
    await new Promise((res) => setTimeout(res, 250));
  }
}
