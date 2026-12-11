'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('../config');

function open() {
  fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
  const handle = new Database(config.dbFile);
  handle.pragma('journal_mode = WAL');
  handle.pragma('foreign_keys = ON');
  handle.pragma('busy_timeout = 5000');
  handle.pragma('synchronous = NORMAL');
  return handle;
}

let current = open();

/**
 * Services take `db` once at require time, so this object has to stay the same
 * even when the file underneath is replaced. Serverless hosts reload the snapshot
 * between requests, which means closing and reopening the file; the proxy sends
 * every call to whichever handle is live.
 */
const db = new Proxy({}, {
  get(_target, prop) {
    const value = current[prop];
    return typeof value === 'function' ? value.bind(current) : value;
  },
  has(_target, prop) { return prop in current; },
});

/** Run a function inside a write transaction (BEGIN IMMEDIATE takes the write
 *  lock up front, which is what stops two checkouts racing for the last item). */
function transaction(fn) {
  return current.transaction(fn).immediate();
}

function close() {
  try { current.close(); } catch { /* already closed */ }
}

function reopen() {
  close();
  current = open();
}

module.exports = { db, transaction, close, reopen, nowIso: () => new Date().toISOString() };
