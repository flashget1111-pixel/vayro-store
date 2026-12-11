'use strict';
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { log } = require('./audit');

// Compared against when the email is unknown, so a wrong email and a wrong
// password take about the same time (no account enumeration by timing).
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-0123456789', 12);

const MAX_FAILURES = 10;
const LOCK_MINUTES = 15;

/** Failed attempts for this email (known or not) in the lock window: the same answer either way. */
function recentFailures(email) {
  return db.prepare(`SELECT COUNT(*) AS c FROM audit_log
    WHERE action = 'admin.login.failed' AND json_extract(meta, '$.email') = ?
      AND created_at > datetime('now', ?)`).get(email, `-${LOCK_MINUTES} minutes`).c;
}

function authenticate(email, password, { ip = null } = {}) {
  const clean = String(email || '').trim().toLowerCase().slice(0, 200);
  if (clean && recentFailures(clean) >= MAX_FAILURES) {
    log({ actorType: 'admin', actorId: null, action: 'admin.login.locked', entity: 'admin', meta: { email: clean }, ip });
    return { ok: false, error: 'الحساب مقفول مؤقتاً بسبب محاولات كتير. جرب بعد ربع ساعة.' };
  }
  const admin = clean ? db.prepare('SELECT * FROM admins WHERE email = ?').get(clean) : null;
  const hash = admin ? admin.password_hash : DUMMY_HASH;
  const ok = bcrypt.compareSync(String(password || ''), hash) && Boolean(admin);
  if (!ok) {
    log({ actorType: 'admin', actorId: admin ? admin.id : null, action: 'admin.login.failed',
      entity: 'admin', entityId: admin ? admin.id : null, meta: { email: clean }, ip });
    return { ok: false, error: 'البريد أو كلمة المرور غلط.' };
  }
  db.prepare("UPDATE admins SET last_login_at = datetime('now') WHERE id = ?").run(admin.id);
  log({ actorType: 'admin', actorId: admin.id, action: 'admin.login', entity: 'admin', entityId: admin.id, ip });
  return { ok: true, admin: { id: admin.id, name: admin.name, email: admin.email, role: admin.role } };
}

function hashPassword(password) {
  return bcrypt.hashSync(password, 12);
}

module.exports = { authenticate, hashPassword };
