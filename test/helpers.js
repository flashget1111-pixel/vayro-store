'use strict';
/**
 * Test harness. Every test file gets a server on a random port and its own data in a
 * separate Postgres database, never the store's live one.
 *
 *   TEST_DATABASE_URL=postgresql://.../vayro_test npm test
 */
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET = 'test-session-secret-that-is-long-enough-1234567890';
process.env.ADMIN_EMAIL = 'admin@test.local';
process.env.ADMIN_PASSWORD = 'TestPassword123!';
process.env.BRAND_NAME = 'VAYRO';
// bcrypt at cost 12 costs seconds per call in a test run; the suite does not need that
// strength, and security.test.js asserts that the production default is still 12.
process.env.BCRYPT_COST = '4';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL is not set: point it at a throwaway Postgres database, never the live one.');
}
if (TEST_DATABASE_URL === process.env.DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must not be the same database as DATABASE_URL.');
}
// The suite drops and rebuilds the schema, so refuse to run against anything that does
// not announce itself as a test database.
{
  const name = new URL(TEST_DATABASE_URL).pathname.replace(/^\//, '');
  if (!/test/i.test(name)) {
    throw new Error(`TEST_DATABASE_URL points at "${name}", which is not a test database. Refusing to wipe it.`);
  }
}
process.env.DATABASE_URL = TEST_DATABASE_URL;

const config = require('../src/config');
const { all, get, run, exec } = require('../src/db');
const { migrate } = require('../src/db/migrate');
const { seed } = require('../src/db/seed');

// The seeded admin is enrolled with a known authenticator secret so tests can complete the 2FA step.
const TEST_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const twofa = require('../src/services/twofa');
const totp = require('../src/lib/totp');

/** Wipes the test database and rebuilds the sample data. Runs once, before the first server starts. */
const ready = (async () => {
  // Reuse the schema when a previous run already built it; a half-applied migration is
  // the one case that still needs a rebuild, and it is detected by the migration table.
  const applied = await all(`SELECT name FROM schema_migrations`).catch(() => []);
  if (!applied.length) {
    await exec('DROP SCHEMA IF EXISTS public CASCADE');
    await exec('CREATE SCHEMA public');
  }
  await migrate();
  // Rows are rebuilt every run: tests rely on starting from the sample data, not on
  // whatever the previous run left behind.
  const tables = (await all(`SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`)).map((r) => r.tablename);
  if (tables.length) {
    await exec(`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
  }
  await seed();
  const row = await get("SELECT id FROM admins WHERE email = 'admin@test.local'");
  if (row) await twofa.enrollDirect(row.id, TEST_TOTP_SECRET);
})();

const { createApp } = require('../src/app');

/** Small query surface so tests do not each build their own client. */
const db = {
  one: (sql, params = []) => get(sql, params),
  many: (sql, params = []) => all(sql, params),
  run: (sql, params = []) => run(sql, params),
  exec: (sql) => exec(sql),
};

async function startServer() {
  await ready;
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
  await db.run('UPDATE admins SET totp_last_step = 0 WHERE email = ?', [email]);
  const t2 = await client.tokenFrom('/admin/2fa');
  const code = totp.codeAt(secret, totp.currentStep());
  return client.request('/admin/2fa', { method: 'POST', form: { _csrf: t2, code } });
}

module.exports = { startServer, createClient, db, config, loginAdmin, TEST_TOTP_SECRET, ready };
