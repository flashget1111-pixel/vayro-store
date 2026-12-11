/**
 * Boots the app, walks the real flows in headless Chrome and saves screenshots.
 * Usage: node scripts/screenshots.mjs [outDir]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Configure the manual-transfer destinations the way the owner would in /admin/settings.
try {
  const Database = require('better-sqlite3');
  const db = new Database('./data/store.db');
  const upsert = db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
  for (const [key, value] of Object.entries({
    instapay_address: 'vayro.store@instapay', instapay_name: 'VAYRO STORE',
    wallet_provider: 'فودافون كاش', wallet_number: '01012345678', wallet_name: 'VAYRO STORE',
    transfer_note: 'اكتب رقم الطلب في خانة المرجع (Reference) عشان نلاقي التحويل بسرعة.',
  })) upsert.run(key, value);
  db.close();
} catch (err) {
  console.log('[settings] skipped:', err.message);
}

const OUT = process.argv[2] || '/downloads/vayro-shots';
const PORT = 3210;
const BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(OUT, { recursive: true });

const env = Object.fromEntries(
  fs.readFileSync('.env', 'utf8').split('\n')
    .filter((line) => line.includes('=') && !line.trim().startsWith('#'))
    .map((line) => {
      const i = line.indexOf('=');
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
    }),
);

const server = spawn(process.execPath, ['server.js'], {
  env: { ...process.env, PORT: String(PORT), APP_URL: BASE, NODE_ENV: 'development' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

async function waitForServer() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not start');
}

const shots = [];
const errors = [];
async function shot(page, name, opts = {}) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, ...opts });
  shots.push(file);
  console.log(`[shot] ${name}.png`);
}

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--font-render-hinting=none'],
});

try {
  await waitForServer();
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 960, deviceScaleFactor: 1.5 });
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('response', (res) => { if (res.status() >= 500) errors.push(`http ${res.status()} ${res.url()}`); });

  await page.goto(`${BASE}/`, { waitUntil: 'networkidle0' });
  await page.evaluate(() => document.fonts.ready);
  await shot(page, '01-home-hero');
  await shot(page, '02-home-full', { fullPage: true });

  // dark mode
  await page.click('[data-theme-toggle]');
  await new Promise((r) => setTimeout(r, 350));
  await shot(page, '03-home-dark');
  await page.click('[data-theme-toggle]');
  await new Promise((r) => setTimeout(r, 250));

  // shop
  await page.goto(`${BASE}/shop`, { waitUntil: 'networkidle0' });
  await shot(page, '04-shop', { fullPage: true });

  // product + add to cart
  await page.goto(`${BASE}/product/oversize-satar`, { waitUntil: 'networkidle0' });
  await shot(page, '05-product', { fullPage: true });
  await page.click('[data-size-group]:not([hidden]) [data-variant-id]:not([disabled])');
  await page.click('[data-add-btn]');
  await page.waitForNavigation({ waitUntil: 'networkidle0' });

  // second item
  await page.goto(`${BASE}/product/cairo-24`, { waitUntil: 'networkidle0' });
  await page.click('[data-size-group]:not([hidden]) [data-variant-id]:not([disabled])');
  await page.click('[data-add-btn]');
  await page.waitForNavigation({ waitUntil: 'networkidle0' });

  await page.goto(`${BASE}/cart`, { waitUntil: 'networkidle0' });
  await shot(page, '06-cart', { fullPage: true });

  // coupon
  await page.type('#coupon-code', 'VAYRO10');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('.coupon__form button')]);

  await page.goto(`${BASE}/checkout`, { waitUntil: 'networkidle0' });
  await page.select('#governorate', 'القاهرة');
  await page.type('#name', 'أحمد محمود');
  await page.type('#phone', '01012345678');
  await page.type('#city', 'مدينة نصر');
  await page.type('#street', 'شارع عباس العقاد، برج ١٢، الدور ٣');
  await page.type('#building', 'شقة ٧');
  await page.type('#notes', 'لو ممكن التوصيل بعد ٦ المغرب');
  await new Promise((r) => setTimeout(r, 300));
  await shot(page, '07-checkout', { fullPage: true });

  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('.summary button[type="submit"]')]);
  await shot(page, '08-order-confirmation', { fullPage: true });

  // admin
  const admin = await browser.newPage();
  await admin.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1.5 });
  admin.on('pageerror', (err) => errors.push(`admin pageerror: ${err.message}`));
  admin.on('response', (res) => { if (res.status() >= 500) errors.push(`http ${res.status()} ${res.url()}`); });
  await admin.goto(`${BASE}/admin/login`, { waitUntil: 'networkidle0' });
  await admin.type('#email', env.ADMIN_EMAIL || 'owner@example.com');
  await admin.type('#password', env.ADMIN_PASSWORD || '');
  await Promise.all([admin.waitForNavigation({ waitUntil: 'networkidle0' }), admin.click('button[type="submit"]')]);
  await shot(admin, '09-admin-dashboard', { fullPage: true });

  await admin.goto(`${BASE}/admin/products`, { waitUntil: 'networkidle0' });
  await shot(admin, '10-admin-products', { fullPage: true });

  const productLink = await admin.$eval('.table-product a', (a) => a.getAttribute('href'));
  await admin.goto(BASE + productLink, { waitUntil: 'networkidle0' });
  await shot(admin, '11-admin-product-edit', { fullPage: true });

  await admin.goto(`${BASE}/admin/orders`, { waitUntil: 'networkidle0' });
  await shot(admin, '12-admin-orders', { fullPage: true });

  const orderLink = await admin.$eval('tbody tr a.mono', (a) => a.getAttribute('href'));
  await admin.goto(BASE + orderLink, { waitUntil: 'networkidle0' });
  await shot(admin, '13-admin-order-detail', { fullPage: true });

  // ---- manual transfer: InstaPay ----
  await page.goto(`${BASE}/product/khat-arabi`, { waitUntil: 'networkidle0' });
  await page.click('[data-size-group]:not([hidden]) [data-variant-id]:not([disabled])');
  await page.click('[data-add-btn]');
  await page.waitForNavigation({ waitUntil: 'networkidle0' });

  await page.goto(`${BASE}/checkout`, { waitUntil: 'networkidle0' });
  await page.select('#governorate', 'الجيزة');
  await page.type('#name', 'منى سيد');
  await page.type('#phone', '01033334444');
  await page.type('#city', 'الدقي');
  await page.type('#street', 'شارع التحرير ١٠، الدور ٢');
  await page.click('input[value="instapay"]');
  await page.waitForSelector('[data-transfer-panel]:not([hidden])');
  await page.type('#sender_name', 'منى محمد سيد');
  await page.type('#sender_phone', '01033334444');
  await page.type('#payment_reference', 'INSTA-20491');
  await new Promise((r) => setTimeout(r, 300));
  await shot(page, '17-checkout-transfer-methods', { fullPage: true });

  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('.summary button[type="submit"]')]);
  await shot(page, '18-transfer-instructions', { fullPage: true });
  const transferOrderUrl = page.url().split('?')[0];

  await admin.goto(`${BASE}/admin/orders`, { waitUntil: 'networkidle0' });
  const firstOrder = await admin.$eval('tbody tr a.mono', (a) => a.getAttribute('href'));
  await admin.goto(BASE + firstOrder, { waitUntil: 'networkidle0' });
  await shot(admin, '19-admin-awaiting-transfer', { fullPage: true });

  await admin.click('.transfer-actions form:last-of-type button');
  await admin.waitForNavigation({ waitUntil: 'networkidle0' });
  await shot(admin, '20-admin-rejected-stock-returned', { fullPage: true });

  // mobile
  const mobile = await browser.newPage();
  await mobile.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  mobile.on('pageerror', (err) => errors.push(`mobile pageerror: ${err.message}`));
  await mobile.goto(`${BASE}/`, { waitUntil: 'networkidle0' });
  await shot(mobile, '14-mobile-home');
  await mobile.goto(`${BASE}/product/oversize-satar`, { waitUntil: 'networkidle0' });
  await shot(mobile, '15-mobile-product', { fullPage: true });

  // printed invoice
  const invoice = await browser.newPage();
  await invoice.setViewport({ width: 1000, height: 1200, deviceScaleFactor: 1.5 });
  const cookies = await admin.cookies();
  await browser.setCookie(...cookies);
  await invoice.goto(BASE + orderLink + '/invoice', { waitUntil: 'networkidle0' });
  await shot(invoice, '16-invoice', { fullPage: true });

  console.log(`\n[done] ${shots.length} screenshots in ${OUT}`);
  if (errors.length) {
    console.log('[page errors]');
    for (const e of errors) console.log(' -', e);
  } else {
    console.log('[page errors] none');
  }
} finally {
  await browser.close();
  server.kill('SIGTERM');
}
