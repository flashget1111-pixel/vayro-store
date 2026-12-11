'use strict';
/**
 * Session store backed by the shared Postgres database.
 *
 * On a serverless host each request can land on a different copy of the app, so a
 * session kept on local disk is invisible to the next request: the login page loads
 * on one copy and the form post fails its CSRF check on another. Sessions therefore
 * live in the database, not in a per-request file.
 */
const session = require('express-session');
const { get: dbGet, run } = require('../db');

const TTL_MS = 1000 * 60 * 60 * 24 * 14;
const CLEAN_EVERY_MS = 1000 * 60 * 60; // an hour
let lastClean = 0;

async function cleanExpired() {
  if (Date.now() - lastClean < CLEAN_EVERY_MS) return;
  lastClean = Date.now();
  try { await run('DELETE FROM sessions WHERE expires < ?', [Date.now()]); } catch { /* best effort */ }
}

class PgSessionStore extends session.Store {
  get(sid, cb) {
    dbGet('SELECT data, expires FROM sessions WHERE sid = ?', [sid])
      .then((row) => {
        if (!row) return cb(null, null);
        if (Number(row.expires) < Date.now()) {
          run('DELETE FROM sessions WHERE sid = ?', [sid]).catch(() => {});
          return cb(null, null);
        }
        try { return cb(null, JSON.parse(row.data)); } catch { return cb(null, null); }
      })
      .catch((err) => cb(err));
  }

  set(sid, sess, cb) {
    const expires = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + TTL_MS;
    run(`INSERT INTO sessions (sid, data, expires) VALUES (?, ?, ?)
      ON CONFLICT (sid) DO UPDATE SET data = excluded.data, expires = excluded.expires`,
    [sid, JSON.stringify(sess), expires])
      .then(() => { cleanExpired(); cb(null); })
      .catch((err) => cb(err));
  }

  touch(sid, sess, cb) {
    const expires = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + TTL_MS;
    run('UPDATE sessions SET expires = ? WHERE sid = ?', [expires, sid])
      .then(() => cb(null)).catch((err) => cb(err));
  }

  destroy(sid, cb) {
    run('DELETE FROM sessions WHERE sid = ?', [sid]).then(() => cb(null)).catch((err) => cb(err));
  }
}

module.exports = { PgSessionStore };
