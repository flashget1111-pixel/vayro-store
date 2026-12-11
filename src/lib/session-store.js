'use strict';
/** express-session store backed by the app's SQLite file, so sessions survive a restart. */
const session = require('express-session');
const { db } = require('../db');

class SqliteSessionStore extends session.Store {
  constructor() {
    super();
    this.getStmt = db.prepare('SELECT data, expires FROM sessions WHERE sid = ?');
    this.setStmt = db.prepare(`INSERT INTO sessions (sid, data, expires) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires = excluded.expires`);
    this.delStmt = db.prepare('DELETE FROM sessions WHERE sid = ?');
    this.cleanup = db.prepare('DELETE FROM sessions WHERE expires < ?');
    setInterval(() => {
      try { this.cleanup.run(Date.now()); } catch { /* ignore */ }
    }, 1000 * 60 * 30).unref();
  }

  get(sid, cb) {
    try {
      const row = this.getStmt.get(sid);
      if (!row || row.expires < Date.now()) return cb(null, null);
      cb(null, JSON.parse(row.data));
    } catch (err) { cb(err); }
  }

  set(sid, sess, cb) {
    try {
      const expires = sess.cookie?.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + 1000 * 60 * 60 * 24 * 14;
      this.setStmt.run(sid, JSON.stringify(sess), expires);
      cb(null);
    } catch (err) { cb(err); }
  }

  touch(sid, sess, cb) { this.set(sid, sess, cb); }

  destroy(sid, cb) {
    try { this.delStmt.run(sid); cb(null); } catch (err) { cb(err); }
  }
}

module.exports = { SqliteSessionStore };
