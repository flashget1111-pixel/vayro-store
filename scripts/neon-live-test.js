'use strict';
const path = require('path'); const fs = require('fs'); const os = require('os');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
process.env.DB_FILE = path.join(T, 'store.db');
process.env.UPLOAD_DIR = path.join(T, 'uploads');
process.env.NODE_ENV = 'production';
process.env.SESSION_SECRET = 'live-test-session-secret-0123456789abcdef';
const snap = require('../src/services/snapshot');
(async () => {
  console.log('backend:', snap.backend());
  // build a small sqlite file to snapshot
  const Database = require('better-sqlite3');
  const db = new Database(process.env.DB_FILE);
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
  db.prepare('INSERT INTO t (v) VALUES (?)').run('hello-neon-' + Date.now());
  fs.mkdirSync(process.env.UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.UPLOAD_DIR, 'x.txt'), 'upload');
  await snap.snapshotNow(db);
  console.log('uploaded ok');
  // wipe and restore through the real endpoint
  fs.rmSync(T, { recursive: true, force: true });
  const r = await snap.restore();
  console.log('restore:', r, 'db exists:', fs.existsSync(process.env.DB_FILE));
  const db2 = new Database(process.env.DB_FILE, { readonly: true });
  console.log('row:', db2.prepare('SELECT v FROM t').get());
  console.log('upload restored:', fs.existsSync(path.join(process.env.UPLOAD_DIR, 'x.txt')));
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
