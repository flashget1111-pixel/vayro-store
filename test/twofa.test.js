'use strict';
/** Admin two-factor authentication: enforcement, replay, lockout, recovery codes. */
process.env.TRUST_PROXY = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startServer, createClient: rawClient, db } = require('./helpers');
const totp = require('../src/lib/totp');
const twofa = require('../src/services/twofa');

let ipCounter = 0;
/** Every client gets its own source IP (via the trusted proxy header) so per-IP limits do not couple tests. */
function createClient(base) {
  ipCounter += 1;
  const ip = `10.9.${Math.floor(ipCounter / 250)}.${ipCounter % 250 + 1}`;
  const c = rawClient(base);
  const inner = c.request;
  c.request = (path, opts = {}) => inner(path, { ...opts, headers: { 'x-forwarded-for': ip, ...(opts.headers || {}) } });
  const origToken = c.tokenFrom;
  c.tokenFrom = async (path) => {
    const page = await c.request(path);
    const m = page.text.match(/name="_csrf" value="([^"]+)"/);
    return m ? m[1] : null;
  };
  void origToken;
  return c;
}

let base;
let server;
test.before(async () => {
  const started = await startServer();
  base = started.base;
  server = started.server;
});
test.after(() => server.close());

const PASSWORD = 'CorrectHorse-Battery-9';
let counter = 0;
async function newAdmin({ enrolled = true } = {}) {
  counter += 1;
  const email = `tfa${counter}@test.local`;
  const id = (await db.run("INSERT INTO admins (email, password_hash, name, role) VALUES (?, ?, 'T', 'admin')",
    [email, bcrypt.hashSync(PASSWORD, 4)])).lastInsertRowid;
  const secret = totp.generateSecret();
  const codes = enrolled ? await twofa.enrollDirect(id, secret) : null;
  return { id, email, secret, codes };
}

async function passwordStep(client, email, password = PASSWORD) {
  const t = await client.tokenFrom('/admin/login');
  return client.request('/admin/login', { method: 'POST', form: { _csrf: t, email, password } });
}
async function codeStep(client, code, path = '/admin/2fa') {
  const t = await client.tokenFrom(path);
  return client.request(path, { method: 'POST', form: { _csrf: t, code } });
}
const now = (secret, offset = 0) => totp.codeAt(secret, totp.currentStep() + offset);
const isAdmin = async (client) => (await client.request('/admin')).status === 200;

test('RFC 6238 vectors: the TOTP implementation matches the standard', () => {
  const secret = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(totp.codeAt(secret, 59 / 30 | 0), '287082');
  assert.equal(totp.codeAt(secret, 1111111109 / 30 | 0), '081804');
  assert.equal(totp.codeAt(secret, 2000000000 / 30 | 0), '279037');
});

test('the password alone never grants an admin session', async () => {
  const a = await newAdmin();
  const c = createClient(base);
  const r = await passwordStep(c, a.email);
  assert.equal(r.status, 302);
  assert.equal(r.location, '/admin/2fa');
  for (const u of ['/admin', '/admin/orders', '/admin/settings', '/admin/security']) {
    const res = await c.request(u);
    assert.equal(res.status, 302, u);
    assert.equal(res.location, '/admin/login', u);
  }
  assert.equal((await c.request('/admin/2fa/setup')).location, '/admin/login', 'an enrolled admin cannot be pushed into re-enrolment');
  assert.equal((await createClient(base).request('/admin/2fa')).location, '/admin/login', 'no pending login, no 2FA page');
});

test('a correct authenticator code completes the login with a fresh session', async () => {
  const a = await newAdmin();
  const c = createClient(base);
  await passwordStep(c, a.email);
  const before = c.jar.get('vayro.sid');
  const r = await codeStep(c, now(a.secret));
  assert.equal(r.status, 302);
  assert.equal(r.location, '/admin');
  assert.notEqual(c.jar.get('vayro.sid'), before);
  assert.ok(await isAdmin(c));
  assert.ok((await db.one("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'admin.2fa.verified' AND actor_id = ?", [a.id])).c === 1);
});

test('wrong, malformed and empty codes are refused and give no session', async () => {
  const a = await newAdmin();
  const c = createClient(base);
  await passwordStep(c, a.email);
  const good = now(a.secret);
  const wrong = String((Number(good) + 1) % 1000000).padStart(6, '0');
  for (const code of [wrong, '', 'abcdef', '12345', '1234567', '000000 ', "' OR 1=1 --"]) {
    const r = await codeStep(c, code);
    assert.ok([401, 302].includes(r.status), `${code} -> ${r.status}`);
    assert.equal(await isAdmin(c), false, `${code} must not log in`);
    if (r.location === '/admin/login') break;
  }
});

test('five wrong codes cancel the pending login: the password must be entered again', async () => {
  const a = await newAdmin();
  const c = createClient(base);
  await passwordStep(c, a.email);
  const wrong = String((Number(now(a.secret)) + 7) % 1000000).padStart(6, '0');
  let last;
  for (let i = 0; i < 5; i += 1) last = await codeStep(c, wrong);
  assert.equal(last.status, 302);
  assert.equal(last.location, '/admin/login');
  assert.equal((await c.request('/admin/2fa')).location, '/admin/login', 'pending login is gone');
  assert.equal(await isAdmin(c), false);
});

test('replay: a used code cannot be used again, and older codes cannot come back', async () => {
  const a = await newAdmin();
  const code = now(a.secret);
  const c1 = createClient(base);
  await passwordStep(c1, a.email);
  assert.equal((await codeStep(c1, code)).location, '/admin');

  const c2 = createClient(base);
  await passwordStep(c2, a.email);
  assert.equal((await codeStep(c2, code)).status, 401, 'same code, second login');
  assert.equal(await isAdmin(c2), false);
  assert.equal((await codeStep(c2, now(a.secret, -1))).status, 401, 'an earlier time step');
  assert.equal((await codeStep(c2, now(a.secret, 1))).location, '/admin', 'a later step inside the drift window is fine');

  const c3 = createClient(base);
  await passwordStep(c3, a.email);
  assert.equal((await codeStep(c3, code)).status, 401, 'cannot go back after a later step was used');
});

test('a code from outside the drift window is refused', async () => {
  const a = await newAdmin();
  const c = createClient(base);
  await passwordStep(c, a.email);
  assert.equal((await codeStep(c, now(a.secret, -6))).status, 401);
  assert.equal((await codeStep(c, now(a.secret, 6))).status, 401);
  assert.equal(await isAdmin(c), false);
});

test('an admin without 2FA must enrol before getting any access; secrets and recovery codes are stored protected', async () => {
  const a = await newAdmin({ enrolled: false });
  const c = createClient(base);
  const r = await passwordStep(c, a.email);
  assert.equal(r.location, '/admin/2fa/setup');
  assert.equal(await isAdmin(c), false, 'no access while enrolment is pending');
  assert.equal((await c.request('/admin/orders')).location, '/admin/login');

  const page = await c.request('/admin/2fa/setup');
  assert.equal(page.status, 200);
  assert.match(page.text, /<svg/);
  const secret = page.text.match(/qr-secret[^>]*>([^<]+)</)[1].replace(/\s/g, '');
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.equal((await db.one('SELECT totp_secret FROM admins WHERE id = ?', [a.id])).totp_secret, null, 'not saved before it is confirmed');

  assert.equal((await codeStep(c, '000000', '/admin/2fa/setup')).status, 401);
  assert.equal(await isAdmin(c), false);

  const ok = await codeStep(c, totp.codeAt(secret, totp.currentStep()), '/admin/2fa/setup');
  assert.equal(ok.status, 200);
  const codes = [...ok.text.matchAll(/<li>([a-z0-9]{5}-[a-z0-9]{5})<\/li>/g)].map((m) => m[1]);
  assert.equal(codes.length, 10);
  assert.equal(await isAdmin(c), true);

  const row = (await db.one('SELECT totp_secret, totp_enabled_at FROM admins WHERE id = ?', [a.id]));
  assert.ok(row.totp_enabled_at);
  assert.ok(!row.totp_secret.includes(secret), 'secret is encrypted at rest');
  assert.match(row.totp_secret, /^v1:/);
  const stored = (await db.many('SELECT code_hash FROM admin_recovery_codes WHERE admin_id = ?', [a.id])).map((r) => r.code_hash).join(' ');
  for (const code of codes) assert.ok(!stored.includes(code.replace('-', '')) && !stored.includes(code), 'recovery codes are hashed');

  const again = createClient(base);
  assert.equal((await passwordStep(again, a.email)).location, '/admin/2fa', 'next login asks for the code, not enrolment');
});

test('recovery codes work exactly once, warn the admin, and regeneration kills the old set', async () => {
  const a = await newAdmin();
  const [first, second] = a.codes;
  const c = createClient(base);
  await passwordStep(c, a.email);
  assert.equal((await codeStep(c, first)).location, '/admin');
  assert.match((await c.request('/admin')).text, /باقي 9 أكواد/);
  assert.equal(await twofa.recoveryLeft(a.id), 9);

  const c2 = createClient(base);
  await passwordStep(c2, a.email);
  assert.equal((await codeStep(c2, first)).status, 401, 'a used recovery code is dead');
  assert.equal((await codeStep(c2, 'xxxxx-xxxxx')).status, 401);
  assert.equal((await codeStep(c2, second.toUpperCase().replace('-', ' '))).location, '/admin', 'formatting is forgiven');

  const t = await c.tokenFrom('/admin/security');
  const bad = await c.request('/admin/security/recovery-codes', { method: 'POST', form: { _csrf: t, code: '000000' } });
  assert.equal(bad.status, 401);
  const good = await c.request('/admin/security/recovery-codes', { method: 'POST', form: { _csrf: t, code: now(a.secret, 1) } });
  assert.equal(good.status, 200);
  const fresh = [...good.text.matchAll(/<li>([a-z0-9]{5}-[a-z0-9]{5})<\/li>/g)].map((m) => m[1]);
  assert.equal(fresh.length, 10);
  const c3 = createClient(base);
  await passwordStep(c3, a.email);
  assert.equal((await codeStep(c3, a.codes[2])).status, 401, 'old set no longer works');
  assert.equal((await codeStep(c3, fresh[0])).location, '/admin');
});

test('account lockout: repeated failures lock the account even against the right code, then it clears', async () => {
  const a = await newAdmin();
  for (let i = 0; i < 10; i += 1) {
    await db.run("INSERT INTO audit_log (actor_type, actor_id, action, meta, ip) VALUES ('admin', ?, 'admin.2fa.failed', '{}', ?)",
      [a.id, `10.1.0.${i}`]);
  }
  assert.ok(await twofa.isLocked(a.id));
  const c = createClient(base);
  await passwordStep(c, a.email);
  const r = await codeStep(c, now(a.secret));
  assert.equal(r.status, 302);
  assert.equal(r.location, '/admin/login');
  assert.equal(await isAdmin(c), false);
  const rec = createClient(base);
  await passwordStep(rec, a.email);
  assert.equal((await codeStep(rec, a.codes[0])).location, '/admin/login', 'recovery codes are locked too');

  (await db.run("DELETE FROM audit_log WHERE action = 'admin.2fa.failed' AND actor_id = ?", [a.id]));
  const ok = createClient(base);
  await passwordStep(ok, a.email);
  assert.equal((await codeStep(ok, now(a.secret))).location, '/admin');
});

test('an expired pending login is refused', async () => {
  const a = await newAdmin();
  const c = createClient(base);
  await passwordStep(c, a.email);
  const sid = decodeURIComponent(c.jar.get('vayro.sid')).slice(2).split('.')[0];
  const row = (await db.one('SELECT data FROM sessions WHERE sid = ?', [sid]));
  const data = JSON.parse(row.data);
  data.pending2fa.exp = Date.now() - 1000;
  (await db.run('UPDATE sessions SET data = ? WHERE sid = ?', [JSON.stringify(data), sid]));
  assert.equal((await c.request('/admin/2fa')).location, '/admin/login');
  assert.equal(await isAdmin(c), false);
});

test('the security page and recovery-code regeneration need a full admin session', async () => {
  const c = createClient(base);
  const t = await c.tokenFrom('/track');
  assert.equal((await c.request('/admin/security')).location, '/admin/login');
  assert.equal((await c.request('/admin/security/recovery-codes', { method: 'POST', form: { _csrf: t, code: '123456' } })).location, '/admin/login');
  const a = await newAdmin();
  await passwordStep(c, a.email);
  assert.equal((await c.request('/admin/security')).location, '/admin/login', 'password step only is not enough');
});

test('a reset (server-side) forces the admin to enrol again', async () => {
  const a = await newAdmin();
  await twofa.reset(a.id);
  const c = createClient(base);
  assert.equal((await passwordStep(c, a.email)).location, '/admin/2fa/setup');
  assert.equal(await twofa.recoveryLeft(a.id), 0);
  assert.equal((await db.one('SELECT totp_secret FROM admins WHERE id = ?', [a.id])).totp_secret, null);
});

/* Last: this exhausts the per-IP limiter for 2FA codes. */
test('guessing codes from one IP is rate limited', async () => {
  const codes = [];
  const c = createClient(base);
  // The limiter allows 10 attempts per window; the eleventh is already past the limit.
  for (let i = 0; i < 11; i += 1) {
    const a = await newAdmin();
    await passwordStep(c, a.email);
    codes.push((await codeStep(c, '000000')).status);
  }
  assert.ok(codes.includes(429), `statuses: ${codes}`);
});
