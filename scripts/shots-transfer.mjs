import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const OUT = '/downloads/vayro-shots';
const PORT = 3211;
const BASE = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log('[t]', ...a);

const env = Object.fromEntries(fs.readFileSync('.env', 'utf8').split('\n')
  .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
  .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));

const server = spawn(process.execPath, ['server.js'], {
  env: { ...process.env, PORT: String(PORT), APP_URL: BASE }, stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

async function waitUp() {
  for (let i = 0; i < 80; i += 1) {
    try { if ((await fetch(`${BASE}/healthz`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not start');
}

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars'],
});
const errors = [];
try {
  await waitUp();
  log('server up');
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1.5 });
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(`${BASE}/product/khat-arabi`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-variant-id]:not([disabled])');
  await page.click('[data-size-group]:not([hidden]) [data-variant-id]:not([disabled])');
  await page.click('[data-add-btn]');
  await page.waitForNavigation({ waitUntil: 'domcontentloaded' });
  log('added to cart', page.url());

  await page.goto(`${BASE}/checkout`, { waitUntil: 'domcontentloaded' });
  await page.select('#governorate', 'الجيزة');
  await page.type('#name', 'منى سيد');
  await page.type('#phone', '01033334444');
  await page.type('#city', 'الدقي');
  await page.type('#street', 'شارع التحرير ١٠، الدور ٢');
  await page.evaluate(() => document.querySelector('input[value="instapay"]').click());
  await page.waitForFunction(() => {
    const p = document.querySelector('[data-transfer-panel]');
    return p && !p.hidden;
  }, { timeout: 8000 });
  await page.type('#sender_name', 'منى محمد سيد');
  await page.type('#sender_phone', '01033334444');
  await page.type('#payment_reference', 'INSTA-20491');
  await new Promise((r) => setTimeout(r, 400));
  await page.evaluate(() => { const h=[...document.querySelectorAll('h2,h3')].find(x=>x.textContent.includes('طريقة الدفع')); (h||document.body).scrollIntoView({ block: 'start' }); window.scrollBy(0,-90); });
  await new Promise((r) => setTimeout(r, 300));
  await page.screenshot({ path: path.join(OUT, '17-checkout-transfer-methods.png') });
  log('shot 17');

  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.click('.summary button[type="submit"]'),
  ]);
  log('order page', page.url());
  await page.screenshot({ path: path.join(OUT, '18-transfer-instructions.png'), fullPage: true });
  log('shot 18');

  const admin = await browser.newPage();
  await admin.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1.5 });
  admin.on('pageerror', (e) => errors.push(e.message));
  await admin.goto(`${BASE}/admin/login`, { waitUntil: 'domcontentloaded' });
  await admin.type('#email', env.ADMIN_EMAIL);
  await admin.type('#password', env.ADMIN_PASSWORD);
  await Promise.all([admin.waitForNavigation({ waitUntil: 'domcontentloaded' }), admin.click('button[type="submit"]')]);
  log('admin in');

  await admin.goto(`${BASE}/admin/orders`, { waitUntil: 'domcontentloaded' });
  const href = await admin.$eval('tbody tr a.mono', (a) => a.getAttribute('href'));
  await admin.goto(BASE + href, { waitUntil: 'domcontentloaded' });
  await new Promise((r) => setTimeout(r, 400));
  await admin.screenshot({ path: path.join(OUT, '19-admin-awaiting-transfer.png'), fullPage: true });
  log('shot 19', href);

  await Promise.all([
    admin.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    admin.evaluate(() => {
      const form = [...document.querySelectorAll('form')].find((f) => f.querySelector('input[value="rejected"]'));
      form.submit();
    }),
  ]);
  await new Promise((r) => setTimeout(r, 400));
  await admin.screenshot({ path: path.join(OUT, '20-admin-rejected-stock-returned.png'), fullPage: true });
  log('shot 20');
  log('errors:', errors.length ? errors.join(' | ') : 'none');
} catch (err) {
  console.error('[t] FAILED', err.message);
} finally {
  await browser.close();
  server.kill('SIGTERM');
}
