'use strict';
/** Restart test: crash/stop the container, wipe its local disk, boot again, check nothing was lost. */
const { spawn, execSync } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path');
const assert = require('assert');
const totp = require('../src/lib/totp');

const ROOT = path.resolve(__dirname, '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'persist-'));
const LOCAL = path.join(T, 'local'); const PERSIST = path.join(T, 'persist'); fs.mkdirSync(PERSIST);
const PORT = 7870; const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_PW = 'PersistTest-Pw-9x!'; const ADMIN_EMAIL = 'owner@persist.test';
const env = { ...process.env, NODE_ENV: 'production', PORT: String(PORT), TRUST_PROXY: '1', PREVIEW_BANNER: '1',
  DB_FILE: path.join(LOCAL, 'store.db'), UPLOAD_DIR: path.join(LOCAL, 'uploads'), PERSIST_DIR: PERSIST, SNAPSHOT_INTERVAL_MS: '1000',
  SESSION_SECRET: 'persist-test-session-secret-0123456789abcdef', APP_ENCRYPTION_KEY: 'persist-test-encryption-key-0123456789',
  ADMIN_EMAIL, ADMIN_PASSWORD: ADMIN_PW, APP_URL: 'https://example.test' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; const ok = (name, cond, extra = '') => { results.push([cond, name, extra]); console.log(cond ? 'PASS' : 'FAIL', name, extra); };

async function boot() {
  const child = spawn('bash', ['deploy/entrypoint.sh'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => (log += d)); child.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 60; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch {} await sleep(300); }
  child.log = () => log; return child;
}
function client() {
  const jar = new Map();
  async function request(p, o = {}) {
    const headers = { 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https', ...(o.headers || {}) };
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let body = o.body; if (o.form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(o.form).toString(); }
    const r = await fetch(BASE + p, { method: o.method || 'GET', headers, body, redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) { const [pair] = c.split(';'); const i = pair.indexOf('='); jar.set(pair.slice(0, i), pair.slice(i + 1)); }
    return { status: r.status, text: await r.text(), location: r.headers.get('location'), headers: r.headers };
  }
  const token = async (p) => (await request(p)).text.match(/name="_csrf" value="([^"]+)"/)?.[1];
  return { request, token };
}
async function order(method) {
  const c = client(); const page = await c.request('/product/khat-arabi');
  const vid = page.text.match(/data-variant-id="(\d+)"/)[1]; const t = page.text.match(/name="_csrf" value="([^"]+)"/)?.[1];
  const add = await c.request('/cart/add', { method: 'POST', form: { _csrf: t, variant_id: vid, quantity: 1 } });
  assert.ok(add.status < 400, 'cart add ' + add.status);
  const t2 = await c.token('/checkout'); const f = new FormData();
  f.set('_csrf', t2); f.set('name', 'عميل اختبار'); f.set('phone', '01012345678'); f.set('governorate', 'القاهرة'); f.set('city', 'مدينة نصر'); f.set('street', 'شارع 9'); f.set('payment_method', method);
  if (method !== 'cod') { f.set('sender_name', 'عميل'); f.set('sender_phone', '01012345678'); f.set('payment_reference', 'REF-' + Date.now());
    f.set('proof', new Blob([Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from('persist-proof')])], { type: 'image/png' }), 'proof.png'); }
  const r = await c.request(`/checkout?_csrf=${t2}`, { method: 'POST', body: f });
  assert.strictEqual(r.status, 302, 'checkout ' + r.status); return r.location.split('?')[0].split('/').pop();
}
async function adminLogin(c, secret, stepOffset = 0) {
  let t = await c.token('/admin/login');
  const r1 = await c.request('/admin/login', { method: 'POST', form: { _csrf: t, email: ADMIN_EMAIL, password: ADMIN_PW } });
  if (r1.location !== '/admin/2fa') return { r1 };
  t = await c.token('/admin/2fa');
  const r2 = await c.request('/admin/2fa', { method: 'POST', form: { _csrf: t, code: totp.codeAt(secret, totp.currentStep() + stepOffset) } });
  return { r1, r2 };
}
const wipe = () => fs.rmSync(LOCAL, { recursive: true, force: true });

(async () => {
  let child = await boot();
  ok('first boot: no snapshot yet, seeds demo data', /restore: no snapshot found/.test(child.log()));
  // enrol 2FA
  const a = client(); let t = await a.token('/admin/login');
  await a.request('/admin/login', { method: 'POST', form: { _csrf: t, email: ADMIN_EMAIL, password: ADMIN_PW } });
  const setup = await a.request('/admin/2fa/setup');
  const secret = setup.text.match(/qr-secret"[^>]*>([^<]+)</)[1].replace(/\s/g, '');
  t = await a.token('/admin/2fa/setup');
  const en = await a.request('/admin/2fa/setup', { method: 'POST', form: { _csrf: t, code: totp.codeAt(secret, totp.currentStep()) } });
  const codes = [...en.text.matchAll(/<li[^>]*>\s*([a-z0-9]{5}-[a-z0-9]{5})\s*<\/li>/g)].map((m) => m[1]);
  ok('2FA enrolled, 10 recovery codes shown', codes.length === 10, `codes=${codes.length}`);
  // change settings
  t = await a.token('/admin/settings');
  const st = await a.request('/admin/settings', { method: 'POST', form: { _csrf: t, instapay_address: 'real-test@instapay', instapay_name: 'Persist Tester', wallet_provider: 'Vodafone Cash', wallet_number: '01099998888', wallet_name: 'Persist Tester', transfer_note: 'persist-note' } });
  ok('admin settings saved', st.status === 302, String(st.status));
  const o1 = await order('instapay'); const o2 = await order('cod');
  ok('two orders placed before the crash', Boolean(o1 && o2), `${o1} ${o2}`);
  await sleep(4000);
  ok('snapshot archive written', fs.existsSync(path.join(PERSIST, 'vayro-snapshot.tgz')), `${fs.statSync(path.join(PERSIST, 'vayro-snapshot.tgz')).size} bytes`);

  // crash: SIGKILL, wipe local disk
  child.kill('SIGKILL'); await sleep(500); wipe();
  child = await boot();
  ok('after crash + wiped disk: restored from snapshot', /restore: restored/.test(child.log()), (child.log().match(/\[snapshot\] restore: .*/) || [''])[0]);
  const b = client(); const login = await adminLogin(b, secret, 1);
  ok('admin password + TOTP login still works (2FA enrolment survived)', login.r1.location === '/admin/2fa' && login.r2?.location === '/admin', `${login.r1.location} -> ${login.r2?.location}`);
  ok('settings survived', (await b.request('/admin/settings')).text.includes('01099998888'));
  const list = (await b.request('/admin/orders')).text;
  ok('both orders listed after restore', list.includes(o1) && list.includes(o2));
  const od = (await b.request('/admin/orders?q=' + o1)).text.match(/href="(\/admin\/orders\/\d+)"/)?.[1];
  const proof = od ? await b.request(od + '/proof') : { status: 0 };
  ok('private receipt image survived and is served to admin', proof.status === 200, String(proof.status));
  const r = await b.request('/admin/login'); void r;
  const o3 = await order('wallet'); ok('fresh wallet-transfer order with receipt works after restore', Boolean(o3), o3);
  const o4 = await order('cod'); ok('fresh COD order works after restore', Boolean(o4), o4);
  // graceful stop (SIGTERM) right after an order, no wait
  child.kill('SIGTERM'); await sleep(2500); wipe();
  child = await boot();
  ok('after SIGTERM + wiped disk: restored again', /restore: restored/.test(child.log()));
  await sleep(31000); const c2 = client(); const l2 = await adminLogin(c2, secret, 1);
  const list2 = (await c2.request('/admin/orders')).text;
  ok('orders placed after the first restore also survived the second', list2.includes(o3) && list2.includes(o4), `l1=${l2.r1.status} ${l2.r1.location} l2=${l2.r2?.status} ${l2.r2?.location}`);
  child.kill('SIGKILL');
  const bad = results.filter((x) => !x[0]).length; console.log(`\n${results.length - bad}/${results.length} passed`); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); process.exit(2); });
