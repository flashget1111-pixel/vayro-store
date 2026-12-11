'use strict';
const fs = require('fs');
const path = require('path');
const { db } = require('./index');

const config = require('../config');

const dir = config.migrationsDir;

function migrate() {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const applied = new Set(db.prepare('SELECT name FROM schema_migrations').all().map((r) => r.name));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  let count = 0;
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    // Table rebuilds cannot run inside a transaction with foreign keys on.
    const rebuild = sql.includes('-- migrate:no-transaction');
    if (rebuild) db.pragma('foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (name) VALUES (?)').run(file);
      db.exec('COMMIT');
      if (rebuild) {
        db.pragma('foreign_keys = ON');
        const problems = db.pragma('foreign_key_check');
        if (problems.length) throw new Error(`foreign key check failed after ${file}: ${JSON.stringify(problems)}`);
      }
      console.log(`[migrate] applied ${file}`);
      count += 1;
    } catch (err) {
      db.exec('ROLLBACK');
      if (rebuild) db.pragma('foreign_keys = ON');
      throw err;
    }
  }
  if (count === 0) console.log('[migrate] database is up to date');
}

if (require.main === module) migrate();
module.exports = { migrate };
