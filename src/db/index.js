'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('../config');

fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });

const db = new Database(config.dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');
db.pragma('synchronous = NORMAL');

/** Run a function inside a write transaction (BEGIN IMMEDIATE takes the write
 *  lock up front, which is what stops two checkouts racing for the last item). */
function transaction(fn) {
  return db.transaction(fn).immediate();
}

module.exports = { db, transaction, nowIso: () => new Date().toISOString() };
