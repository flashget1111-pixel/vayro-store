'use strict';
const bcrypt = require('bcryptjs');
const config = require('../config');
const { get: dbGet, run } = require('../db');

const BCRYPT_COST = config.security.bcryptCost;
const { log } = require('./audit');

// Compared against when the email is unknown, so a wrong email and a wrong
// password take about the same time (no account enumeration by timing).
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-0123456789', BCRYPT_COST);

const MAX_FAILURES = 10;
const LOCK_MINUTES = 15;

/** Failed attempts for this email (known or not) in the lock window: the same answer either way. */
async function recentFailures(email) {
  const since = new Date(Date.now() - LOCK_MINUTES * 60_000).toISOString();
  const row = await dbGet(`SELECT COUNT(*) AS c FROM audit_log
    WHERE action = 'admin.login.failed' AND meta::jsonb->>'email' = ?
      AND created_at > ?`, [email, since]);
  return Number(row.c);
}

async function authenticate(email, password, { ip = null } = {}) {
  const clean = String(email || '').trim().toLowerCase().slice(0, 200);
  if (clean && (await recentFailures(clean)) >= MAX_FAILURES) {
    await log({ actorType: 'admin', actorId: null, action: 'admin.login.locked', entity: 'admin', meta: { email: clean }, ip });
    return { ok: false, error: 'الحساب مقفول مؤقتاً بسبب محاولات كتير. جرب بعد ربع ساعة.' };
  }
  const admin = clean ? await dbGet('SELECT * FROM admins WHERE email = ?', [clean]) : null;
  const hash = admin ? admin.password_hash : DUMMY_HASH;
  const ok = bcrypt.compareSync(String(password || ''), hash) && Boolean(admin);
  if (!ok) {
    await log({ actorType: 'admin', actorId: admin ? admin.id : null, action: 'admin.login.failed',
      entity: 'admin', entityId: admin ? admin.id : null, meta: { email: clean }, ip });
    return { ok: false, error: 'البريد أو كلمة المرور غلط.' };
  }
  await run("UPDATE admins SET last_login_at = datetime('now') WHERE id = ?", [admin.id]);
  await log({ actorType: 'admin', actorId: admin.id, action: 'admin.login', entity: 'admin', entityId: admin.id, ip });
  return { ok: true, admin: { id: admin.id, name: admin.name, email: admin.email, role: admin.role } };
}

function hashPassword(password) {
  return bcrypt.hashSync(password, BCRYPT_COST);
}

module.exports = { authenticate, hashPassword };
