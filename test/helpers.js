'use strict';
const path = require('path');

process.env.NODE_ENV = 'test';
process.env.DB_FILE = `./data/test-${process.pid}.db`;
process.env.SESSION_SECRET = 'test-session-secret-that-is-long-enough-1234567890';
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'TestPassword123!';
process.env.BRAND_NAME = 'VAYRO';

const fs = require('fs');
const config = require('../src/config');
for (const suffix of ['', '-wal', '-shm']) {
  const file = config.dbFile + suffix;
  if (fs.existsSync(file)) fs.unlinkSync(file);
}

const { migrate } = require('../src/db/migrate');
const { seed } = require('../src/db/seed');
migrate();
seed();

// The seeded admin is enrolled with a known authenticator secret so tests can complete the 2FA step.
const TEST_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const twofa = require('../src/services/twofa');
const totp = require('../src/lib/totp');
{
  const row = require('../src/db').db.prepare("SELECT id FROM admins WHERE email = 'admin@test.local'").get();
  if (row) twofa.enrollDirect(row.id, TEST_TOTP_SECRET);
}

const { createApp } = require('../src/app');
const { db } = require('../src/db');

function startServer() {
  const app = createApp();
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

/** Minimal browser-ish client: keeps cookies, extracts CSRF tokens from HTML. */
function createClient(base) {
  const jar = new Map();
  async function request(pathname, options = {}) {
    const headers = Object.assign({}, options.headers);
    if (jar.size) headers.cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    if (options.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      options.body = new URLSearchParams(options.form).toString();
    }
    const res = await fetch(base + pathname, { ...options, headers, redirect: 'manual' });
    const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const cookie of setCookie) {
      const [pair] = cookie.split(';');
      const idx = pair.indexOf('=');
      jar.set(pair.slice(0, idx), pair.slice(idx + 1));
    }
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, location: res.headers.get('location') };
  }
  async function tokenFrom(pathname) {
    const page = await request(pathname);
    const match = page.text.match(/name="_csrf" value="([^"]+)"/);
    return match ? match[1] : null;
  }
  return { request, tokenFrom, jar };
}

/** Full admin login: password, then the authenticator code. Resets the replay guard so tests can log in repeatedly. */
async function loginAdmin(client, { email = 'admin@test.local', password = 'TestPassword123!', secret = TEST_TOTP_SECRET } = {}) {
  const t = await client.tokenFrom('/admin/login');
  const first = await client.request('/admin/login', { method: 'POST', form: { _csrf: t, email, password } });
  if (first.status !== 302 || first.location !== '/admin/2fa') return first;
  db.prepare('UPDATE admins SET totp_last_step = 0 WHERE email = ?').run(email);
  const t2 = await client.tokenFrom('/admin/2fa');
  const code = totp.codeAt(secret, totp.currentStep());
  return client.request('/admin/2fa', { method: 'POST', form: { _csrf: t2, code } });
}

module.exports = { startServer, createClient, db, config, loginAdmin, TEST_TOTP_SECRET };
