'use strict';
/** Applies the Postgres schema. Safe when two cold starts boot at the same time. */
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { exec, all, get } = require('./index');

const dir = path.join(__dirname, 'postgres');
const LOCK_KEY = 48237711;

async function migrate() {
  await exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    applied_at text NOT NULL DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`);

  // One migrator at a time: a second boot waits instead of racing the same DDL.
  await get('SELECT pg_advisory_lock(?) AS locked', [LOCK_KEY]);
  try {
    const applied = new Set((await all('SELECT name FROM schema_migrations')).map((r) => r.name));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    let count = 0;
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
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
