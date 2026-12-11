'use strict';
/**
 * Snapshot / restore for hosts with no permanent disk.
 * The live database stays on local disk (SQLite needs real file locking). A
 * consistent copy of the database, the private transfer receipts and the product
 * uploads is written as one archive shortly after anything changes, and again on
 * shutdown. On an empty container, restore() brings it back before the server starts.
 *
 * Two backends:
 *  - "dir"  : PERSIST_DIR points at a mounted volume (a real filesystem).
 *  - "neon" : NEON_DATABASE_URL points at a Neon Postgres endpoint; the archive is
 *             stored as one base64 row over Neon's HTTP SQL API. Used on hosts that
 *             offer no disk at all.
 *
 * Limit: it is a backup, not a live replica. Writes made in the last few seconds
 * before a crash can be lost.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const config = require('../config');

const PERSIST_DIR = process.env.PERSIST_DIR || '';
const NEON_DATABASE_URL = process.env.NEON_DATABASE_URL || '';
const ARCHIVE = 'vayro-snapshot.tgz';
const dbDir = path.dirname(path.resolve(config.dbFile));
const dirs = () => [config.privateProofsDir, config.uploadsDir].filter(Boolean).map((d) => path.resolve(d));

function dirEnabled() { return Boolean(PERSIST_DIR); }
function neonEnabled() { return Boolean(NEON_DATABASE_URL); }
function enabled() { return dirEnabled() || neonEnabled(); }

/* ---------- Neon HTTP SQL ---------- */

function neonTarget() {
  const u = new URL(NEON_DATABASE_URL);
  return {
    endpoint: `${u.protocol === 'http:' ? 'http' : 'https'}://${u.host}/sql`,
    password: decodeURIComponent(u.password || ''),
    database: u.pathname.replace(/^\//, '') || 'neondb',
  };
}

async function neonQuery(query, params = []) {
  const t = neonTarget();
  const res = await fetch(t.endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      // Neon's HTTP endpoint authenticates from this header alone; an extra
      // Authorization header makes it reject the request.
      'Neon-Connection-String': NEON_DATABASE_URL,
    },
    body: JSON.stringify({ query, params }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`neon ${res.status}: ${text.slice(0, 300)}`);
  try { return JSON.parse(text); } catch { return {}; }
}

async function neonEnsureTable() {
  await neonQuery(
    'CREATE TABLE IF NOT EXISTS vayro_snapshots (id integer primary key, data text not null, updated_at timestamptz not null default now())'
  );
}

async function neonLoad() {
  await neonEnsureTable();
  const out = await neonQuery('SELECT data FROM vayro_snapshots WHERE id = 1');
  const row = (out.rows || [])[0];
  return row && row.data ? Buffer.from(row.data, 'base64') : null;
}

async function neonSave(buffer) {
  await neonEnsureTable();
  await neonQuery(
    'INSERT INTO vayro_snapshots (id, data, updated_at) VALUES (1, $1, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()',
    [buffer.toString('base64')]
  );
}

/* ---------- restore ---------- */

function extractArchive(archivePath) {
  fs.mkdirSync(dbDir, { recursive: true });
  const stage = fs.mkdtempSync(path.join(dbDir, '.restore-'));
  try {
    execFileSync('tar', ['-xzf', archivePath, '-C', stage]);
    if (!fs.existsSync(path.join(stage, 'store.db'))) throw new Error('snapshot has no database');
    for (const d of ['transfer-proofs', 'uploads']) {
      const src = path.join(stage, d);
      const dest = d === 'uploads' ? path.resolve(config.uploadsDir) : path.resolve(config.privateProofsDir);
      if (fs.existsSync(src)) { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.cpSync(src, dest, { recursive: true }); }
    }
    fs.renameSync(path.join(stage, 'store.db'), config.dbFile);
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

async function restore() {
  if (!enabled()) return 'disabled';
  if (fs.existsSync(config.dbFile)) return 'local db present, not restoring';

  if (dirEnabled()) {
    const archive = path.join(PERSIST_DIR, ARCHIVE);
    if (!fs.existsSync(archive)) return 'no snapshot found';
    extractArchive(archive);
    return 'restored';
  }

  const buffer = await neonLoad();
  if (!buffer) return 'no snapshot found';
  fs.mkdirSync(dbDir, { recursive: true });
  const tmp = path.join(dbDir, `.remote-${process.pid}.tgz`);
  fs.writeFileSync(tmp, buffer);
  try { extractArchive(tmp); } finally { fs.rmSync(tmp, { force: true }); }
  return 'restored from neon';
}

/* ---------- snapshot ---------- */

function buildArchive(db) {
  return (async () => {
    const stage = fs.mkdtempSync(path.join(dbDir, '.snap-'));
    try {
      await db.backup(path.join(stage, 'store.db')); // consistent copy while the app keeps running
      for (const [name, src] of [['transfer-proofs', config.privateProofsDir], ['uploads', config.uploadsDir]]) {
        if (src && fs.existsSync(src)) fs.cpSync(path.resolve(src), path.join(stage, name), { recursive: true });
      }
      const out = path.join(dbDir, `.snap-${process.pid}-${Date.now()}.tgz`);
      execFileSync('tar', ['-czf', out, '-C', stage, '.']);
      try { return fs.readFileSync(out); } finally { fs.rmSync(out, { force: true }); }
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  })();
}

async function snapshotNow(db) {
  if (!enabled()) return false;
  const buffer = await buildArchive(db);

  if (dirEnabled()) {
    fs.mkdirSync(PERSIST_DIR, { recursive: true });
    const tmpOut = path.join(PERSIST_DIR, ARCHIVE + '.tmp');
    fs.writeFileSync(tmpOut, buffer);
    fs.renameSync(tmpOut, path.join(PERSIST_DIR, ARCHIVE));
    return true;
  }

  await neonSave(buffer);
  return true;
}

function fingerprint() {
  let s = '';
  const walk = (p) => {
    if (!fs.existsSync(p)) return;
    const st = fs.statSync(p);
    s += `${p}:${st.mtimeMs}:${st.size};`;
    if (st.isDirectory()) for (const f of fs.readdirSync(p)) walk(path.join(p, f));
  };
  for (const f of [config.dbFile, config.dbFile + '-wal']) walk(f);
  dirs().forEach(walk);
  return s;
}

function start(db, { intervalMs = Number(process.env.SNAPSHOT_INTERVAL_MS) || 15000 } = {}) {
  if (!enabled()) return { stop() {}, flush: async () => false };
  let last = ''; let busy = false;
  const tick = async () => {
    if (busy) return; busy = true;
    try { const fp = fingerprint(); if (fp !== last) { await snapshotNow(db); last = fp; } }
    catch (e) { console.error('[snapshot] failed:', e.message); }
    finally { busy = false; }
  };
  const timer = setInterval(tick, intervalMs); timer.unref();
  return { stop() { clearInterval(timer); }, flush: async () => { last = ''; await tick(); } };
}

module.exports = { restore, start, snapshotNow, enabled, backend: () => (neonEnabled() ? 'neon' : dirEnabled() ? 'dir' : 'none') };
