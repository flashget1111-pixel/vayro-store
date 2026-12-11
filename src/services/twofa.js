'use strict';
const crypto = require('crypto');
const QRCode = require('qrcode');
const { db, transaction } = require('../db');
const config = require('../config');
const totp = require('../lib/totp');
const box = require('../lib/secret-box');
const { log } = require('./audit');

const MAX_FAILURES = 10;
const LOCK_MINUTES = 15;
const RECOVERY_COUNT = 10;

const hashCode = (code) => crypto.createHash('sha256').update(normalizeRecovery(code)).digest('hex');
const normalizeRecovery = (code) => String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function isEnrolled(adminId) {
  const row = db.prepare('SELECT totp_enabled_at FROM admins WHERE id = ?').get(adminId);
  return Boolean(row && row.totp_enabled_at);
}

function recentFailures(adminId) {
  return db.prepare(`SELECT COUNT(*) AS c FROM audit_log
    WHERE action = 'admin.2fa.failed' AND actor_id = ? AND created_at > datetime('now', ?)`)
    .get(adminId, `-${LOCK_MINUTES} minutes`).c;
}
const isLocked = (adminId) => recentFailures(adminId) >= MAX_FAILURES;

function newRecoveryCodes() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: RECOVERY_COUNT }, () => {
    let c = '';
    for (let i = 0; i < 10; i += 1) c += alphabet[crypto.randomInt(alphabet.length)];
    return `${c.slice(0, 5)}-${c.slice(5)}`;
  });
}

function storeRecoveryCodes(adminId, codes) {
  db.prepare('DELETE FROM admin_recovery_codes WHERE admin_id = ?').run(adminId);
  const ins = db.prepare('INSERT INTO admin_recovery_codes (admin_id, code_hash) VALUES (?, ?)');
  for (const c of codes) ins.run(adminId, hashCode(c));
}

async function enrollmentView(admin, secret) {
  const uri = totp.otpauthUri({ secret, account: admin.email, issuer: config.brand.name });
  const qrSvg = await QRCode.toString(uri, { type: 'svg', margin: 1, width: 220, errorCorrectionLevel: 'M' });
  return { secret, uri, qrSvg, grouped: secret.match(/.{1,4}/g).join(' ') };
}

/** Confirms the first code from the app, then switches 2FA on and returns the one-time recovery codes. */
function confirmEnrollment(adminId, secret, token, { ip }) {
  const step = totp.verify(secret, token);
  if (step == null) {
    log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.failed', entity: 'admin', entityId: adminId, meta: { stage: 'enroll' }, ip });
    return { ok: false };
  }
  const codes = newRecoveryCodes();
  transaction(() => {
    db.prepare(`UPDATE admins SET totp_secret = ?, totp_enabled_at = datetime('now'), totp_last_step = ? WHERE id = ?`)
      .run(box.seal(secret), step, adminId);
    storeRecoveryCodes(adminId, codes);
  });
  log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.enabled', entity: 'admin', entityId: adminId, ip });
  return { ok: true, codes };
}

/** Accepts an authenticator code (once per time step) or an unused recovery code (once, ever). */
function verifyLogin(adminId, input, { ip }) {
  if (isLocked(adminId)) return { ok: false, locked: true };
  const admin = db.prepare('SELECT totp_secret, totp_enabled_at, totp_last_step FROM admins WHERE id = ?').get(adminId);
  if (!admin || !admin.totp_enabled_at) return { ok: false };
  const raw = String(input || '').trim();

  if (/^\d{3}\s?\d{3}$/.test(raw)) {
    const step = totp.verify(box.open(admin.totp_secret), raw, { lastStep: admin.totp_last_step });
    if (step != null) {
      const res = db.prepare('UPDATE admins SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?').run(step, adminId, step);
      if (res.changes === 1) {
        log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.verified', entity: 'admin', entityId: adminId, ip });
        return { ok: true, method: 'totp' };
      }
    }
  } else if (normalizeRecovery(raw).length === 10) {
    const res = db.prepare(`UPDATE admin_recovery_codes SET used_at = datetime('now')
      WHERE admin_id = ? AND code_hash = ? AND used_at IS NULL`).run(adminId, hashCode(raw));
    if (res.changes === 1) {
      const left = db.prepare('SELECT COUNT(*) AS c FROM admin_recovery_codes WHERE admin_id = ? AND used_at IS NULL').get(adminId).c;
      log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.recovery_used', entity: 'admin', entityId: adminId, meta: { left }, ip });
      return { ok: true, method: 'recovery', recoveryLeft: left };
    }
  }
  log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.failed', entity: 'admin', entityId: adminId, meta: { stage: 'login' }, ip });
  return { ok: false };
}

function recoveryLeft(adminId) {
  return db.prepare('SELECT COUNT(*) AS c FROM admin_recovery_codes WHERE admin_id = ? AND used_at IS NULL').get(adminId).c;
}

/** New set of recovery codes; the old ones stop working. Needs a fresh authenticator code. */
function regenerateRecoveryCodes(adminId, token, { ip }) {
  if (isLocked(adminId)) return { ok: false, locked: true };
  const admin = db.prepare('SELECT totp_secret, totp_last_step FROM admins WHERE id = ?').get(adminId);
  const step = admin && admin.totp_secret ? totp.verify(box.open(admin.totp_secret), token, { lastStep: admin.totp_last_step }) : null;
  if (step == null || db.prepare('UPDATE admins SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?').run(step, adminId, step).changes !== 1) {
    log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.failed', entity: 'admin', entityId: adminId, meta: { stage: 'regenerate' }, ip });
    return { ok: false };
  }
  const codes = newRecoveryCodes();
  storeRecoveryCodes(adminId, codes);
  log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.codes_regenerated', entity: 'admin', entityId: adminId, ip });
  return { ok: true, codes };
}

/** Local operator action (server access): turns 2FA off so the admin must enrol again at next login. */
function reset(adminId) {
  transaction(() => {
    db.prepare('UPDATE admins SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = 0 WHERE id = ?').run(adminId);
    db.prepare('DELETE FROM admin_recovery_codes WHERE admin_id = ?').run(adminId);
  });
  log({ actorType: 'system', action: 'admin.2fa.reset', entity: 'admin', entityId: adminId });
}

/** Test and tooling helper: enrol directly with a known secret. */
function enrollDirect(adminId, secret) {
  db.prepare(`UPDATE admins SET totp_secret = ?, totp_enabled_at = datetime('now'), totp_last_step = 0 WHERE id = ?`)
    .run(box.seal(secret), adminId);
  const codes = newRecoveryCodes();
  storeRecoveryCodes(adminId, codes);
  return codes;
}

module.exports = {
  isEnrolled, isLocked, enrollmentView, confirmEnrollment, verifyLogin, regenerateRecoveryCodes,
  recoveryLeft, reset, enrollDirect, MAX_FAILURES,
};
