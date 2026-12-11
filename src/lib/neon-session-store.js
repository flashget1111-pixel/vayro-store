'use strict';
/**
 * Session store backed by Neon's HTTP SQL API.
 *
 * On a serverless host each request can land on a different copy of the app, so a
 * session kept on local disk is invisible to the next request: the login page loads
 * on one copy and the form post fails its CSRF check on another. Sessions therefore
 * live in the shared database, not in the per-request SQLite file.
 */
const session = require('express-session');
const snapshot = require('../services/snapshot');

const TTL_MS = 1000 * 60 * 60 * 24 * 14;

class NeonSessionStore extends session.Store {
  constructor() {
    super();
    this.ready = null;
  }

  ensure() {
    if (!this.ready) {
      this.ready = snapshot.sql('CREATE TABLE IF NOT EXISTS vayro_sessions (sid text primary key, data text not null, expires bigint not null)')
        .catch((err) => { this.ready = null; throw err; });
    }
    return this.ready;
  }

  async run(query, params) {
    await this.ensure();
    return snapshot.sql(query, params);
  }

  get(sid, cb) {
    this.run('SELECT data, expires FROM vayro_sessions WHERE sid = $1', [sid])
      .then((out) => {
        const row = (out.rows || [])[0];
        if (!row) return cb(null, null);
        if (Number(row.expires) < Date.now()) {
          this.run('DELETE FROM vayro_sessions WHERE sid = $1', [sid]).catch(() => {});
          return cb(null, null);
        }
        try { return cb(null, JSON.parse(row.data)); } catch { return cb(null, null); }
      })
      .catch((err) => cb(err));
  }

  set(sid, sess, cb) {
    const expires = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + TTL_MS;
    this.run(
      'INSERT INTO vayro_sessions (sid, data, expires) VALUES ($1, $2, $3) ON CONFLICT (sid) DO UPDATE SET data = EXCLUDED.data, expires = EXCLUDED.expires',
      [sid, JSON.stringify(sess), expires]
    ).then(() => cb(null)).catch((err) => cb(err));
  }

  touch(sid, sess, cb) {
    const expires = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + TTL_MS;
    this.run('UPDATE vayro_sessions SET expires = $1 WHERE sid = $2', [expires, sid])
      .then(() => cb(null)).catch((err) => cb(err));
  }

  destroy(sid, cb) {
    this.run('DELETE FROM vayro_sessions WHERE sid = $1', [sid]).then(() => cb(null)).catch((err) => cb(err));
  }
}

module.exports = { NeonSessionStore };
