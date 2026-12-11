'use strict';
const crypto = require('crypto');
const QRCode = require('qrcode');
const { get: dbGet, run, tx } = require('../db');
const config = require('../config');
const totp = require('../lib/totp');
const box = require('../lib/secret-box');
const { log } = require('./audit');

const MAX_FAILURES = 10;
const LOCK_MINUTES = 15;
const RECOVERY_COUNT = 10;

const hashCode = (code) => crypto.createHash('sha256').update(normalizeRecovery(code)).digest('hex');
const normalizeRecovery = (code) => String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '');

async function isEnrolled(adminId) {
  const row = await dbGet('SELECT totp_enabled_at FROM admins WHERE id = ?', [adminId]);
  return Boolean(row && row.totp_enabled_at);
}

async function recentFailures(adminId) {
  const since = new Date(Date.now() - LOCK_MINUTES * 60_000).toISOString();
  const row = await dbGet(`SELECT COUNT(*) AS c FROM audit_log
    WHERE action = 'admin.2fa.failed' AND actor_id = ? AND created_at > ?`, [adminId, since]);
  return Number(row.c);
}
const isLocked = async (adminId) => (await recentFailures(adminId)) >= MAX_FAILURES;

function newRecoveryCodes() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: RECOVERY_COUNT }, () => {
    let c = '';
    for (let i = 0; i < 10; i += 1) c += alphabet[crypto.randomInt(alphabet.length)];
    return `${c.slice(0, 5)}-${c.slice(5)}`;
  });
}

async function storeRecoveryCodes(adminId, codes, client = null) {
  const q = client || { run };
  await q.run('DELETE FROM admin_recovery_codes WHERE admin_id = ?', [adminId]);
  if (!codes.length) return;
  // One statement, not ten round trips: enrolment happens while the admin waits.
  const values = codes.map(() => '(?, ?)').join(', ');
  const params = codes.flatMap((c) => [adminId, hashCode(c)]);
  await q.run(`INSERT INTO admin_recovery_codes (admin_id, code_hash) VALUES ${values}`, params);
}

async function enrollmentView(admin, secret) {
  const uri = totp.otpauthUri({ secret, account: admin.email, issuer: config.brand.name });
  const qrSvg = await QRCode.toString(uri, { type: 'svg', margin: 1, width: 220, errorCorrectionLevel: 'M' });
  return { secret, uri, qrSvg, grouped: secret.match(/.{1,4}/g).join(' ') };
}

/** Confirms the first code from the app, then switches 2FA on and returns the one-time recovery codes. */
async function confirmEnrollment(adminId, secret, token, { ip }) {
  const step = totp.verify(secret, token);
  if (step == null) {
    await log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.failed', entity: 'admin', entityId: adminId, meta: { stage: 'enroll' }, ip });
    return { ok: false };
  }
  const codes = newRecoveryCodes();
  await tx(async (t) => {
    await t.run(`UPDATE admins SET totp_secret = ?, totp_enabled_at = datetime('now'), totp_last_step = ? WHERE id = ?`,
      [box.seal(secret), step, adminId]);
    await storeRecoveryCodes(adminId, codes, t);
  });
  await log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.enabled', entity: 'admin', entityId: adminId, ip });
  return { ok: true, codes };
}

/** Accepts an authenticator code (once per time step) or an unused recovery code (once, ever). */
async function verifyLogin(adminId, input, { ip }) {
  if (await isLocked(adminId)) return { ok: false, locked: true };
  const admin = await dbGet('SELECT totp_secret, totp_enabled_at, totp_last_step FROM admins WHERE id = ?', [adminId]);
  if (!admin || !admin.totp_enabled_at) return { ok: false };
  const raw = String(input || '').trim();

  if (/^\d{3}\s?\d{3}$/.test(raw)) {
    const step = totp.verify(box.open(admin.totp_secret), raw, { lastStep: admin.totp_last_step });
    if (step != null) {
      const res = await run('UPDATE admins SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?', [step, adminId, step]);
      if (res.changes === 1) {
        await log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.verified', entity: 'admin', entityId: adminId, ip });
        return { ok: true, method: 'totp' };
      }
    }
  } else if (normalizeRecovery(raw).length === 10) {
    const res = await run(`UPDATE admin_recovery_codes SET used_at = datetime('now')
      WHERE admin_id = ? AND code_hash = ? AND used_at IS NULL`, [adminId, hashCode(raw)]);
    if (res.changes === 1) {
      const left = await recoveryLeft(adminId);
      await log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.recovery_used', entity: 'admin', entityId: adminId, meta: { left }, ip });
      return { ok: true, method: 'recovery', recoveryLeft: left };
    }
  }
  await log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.failed', entity: 'admin', entityId: adminId, meta: { stage: 'login' }, ip });
  return { ok: false };
}

async function recoveryLeft(adminId) {
  const row = await dbGet('SELECT COUNT(*) AS c FROM admin_recovery_codes WHERE admin_id = ? AND used_at IS NULL', [adminId]);
  return Number(row.c);
}

/** New set of recovery codes; the old ones stop working. Needs a fresh authenticator code. */
async function regenerateRecoveryCodes(adminId, token, { ip }) {
  if (await isLocked(adminId)) return { ok: false, locked: true };
  const admin = await dbGet('SELECT totp_secret, totp_last_step FROM admins WHERE id = ?', [adminId]);
  const step = admin && admin.totp_secret ? totp.verify(box.open(admin.totp_secret), token, { lastStep: admin.totp_last_step }) : null;
  const bumped = step == null ? null
    : await run('UPDATE admins SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?', [step, adminId, step]);
  if (!bumped || bumped.changes !== 1) {
    await log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.failed', entity: 'admin', entityId: adminId, meta: { stage: 'regenerate' }, ip });
    return { ok: false };
  }
  const codes = newRecoveryCodes();
  await storeRecoveryCodes(adminId, codes);
  await log({ actorType: 'admin', actorId: adminId, action: 'admin.2fa.codes_regenerated', entity: 'admin', entityId: adminId, ip });
  return { ok: true, codes };
}

/** Local operator action (server access): turns 2FA off so the admin must enrol again at next login. */
async function reset(adminId) {
  await tx(async (t) => {
    await t.run('UPDATE admins SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = 0 WHERE id = ?', [adminId]);
    await t.run('DELETE FROM admin_recovery_codes WHERE admin_id = ?', [adminId]);
  });
  await log({ actorType: 'system', action: 'admin.2fa.reset', entity: 'admin', entityId: adminId });
}

/** Test and tooling helper: enrol directly with a known secret. */
async function enrollDirect(adminId, secret) {
  await run(`UPDATE admins SET totp_secret = ?, totp_enabled_at = datetime('now'), totp_last_step = 0 WHERE id = ?`,
    [box.seal(secret), adminId]);
  const codes = newRecoveryCodes();
  await storeRecoveryCodes(adminId, codes);
  return codes;
}

module.exports = {
  isEnrolled, isLocked, enrollmentView, confirmEnrollment, verifyLogin, regenerateRecoveryCodes,
  recoveryLeft, reset, enrollDirect, MAX_FAILURES,
};
