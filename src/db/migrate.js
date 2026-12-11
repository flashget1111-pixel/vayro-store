'use strict';
/** Applies the Postgres schema. Safe when two cold starts boot at the same time. */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { exec, all, get } = require('./index');

/**
 * The SQL files are copied next to the function, not to src/db, so a bundled build
 * has to look in a few places. Whichever exists first wins.
 */
function sqlDir() {
  const candidates = [
    path.join(__dirname, 'postgres'),
    path.join(process.cwd(), 'src', 'db', 'postgres'),
    '/var/task/src/db/postgres',
    path.join(process.cwd(), '..', 'src', 'db', 'postgres'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isDirectory()) return candidate;
    } catch { /* not here */ }
  }
  throw new Error(`[migrate] SQL folder not found, looked in: ${candidates.join(', ')}`);
}
const LOCK_KEY = 48237711;

async function migrate() {
  await exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    applied_at text NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`);

  // One migrator at a time: a second boot waits instead of racing the same DDL.
  await get('SELECT pg_advisory_lock(?) AS locked', [LOCK_KEY]);
  try {
    const applied = new Set((await all('SELECT name FROM schema_migrations')).map((r) => r.name));
    const files = fs.readdirSync(sqlDir()).filter((f) => f.endsWith('.sql')).sort();
    let count = 0;
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = fs.readFileSync(path.join(sqlDir(), file), 'utf8');
      await exec(sql);
      await exec(`INSERT INTO schema_migrations (name) VALUES ('${file.replace(/'/g, "''")}')`);
      console.log(`[migrate] applied ${file}`);
      count += 1;
    }
    if (!count) console.log('[migrate] database is up to date');
    return count;
  } finally {
    await get('SELECT pg_advisory_unlock(?) AS unlocked', [LOCK_KEY]);
  }
}

module.exports = { migrate };
