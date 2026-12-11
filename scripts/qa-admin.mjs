import fs from 'node:fs';
import { createRequire } from 'node:module';
import { target, launch, mobilePage, step, report, sleep, go } from './qa-lib.mjs';
const require = createRequire(import.meta.url);
const totp = require('../src/lib/totp.js');
const env = Object.fromEntries(fs.readFileSync(`${process.env.HOME}/preview/env.sh`, 'utf8').matchAll(/(ADMIN_EMAIL|ADMIN_PASSWORD)=(\S+)/g).map((m) => [m[1], m[2].replace(/'/g, '')]));
const t = await target();
console.log('target', t.url);
const browser = await launch(t);
const page = await mobilePage(browser);
page.on('dialog', (d) => d.accept());
const text = () => page.evaluate(() => document.body.innerText);
const nav = (p) => Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }), p]);
const A = (p) => go(page, t, p);
async function fill(sel, value) { await page.$eval(sel, (e) => { e.value = ''; }); await page.type(sel, value); }
const expectOk = async (p) => { const s = await A(p); if (s !== 200) throw new Error(`${p} -> ${s}`); };
let secret; let codes; const png = '/tmp/receipt.png';
const loginPw = async (pw = env.ADMIN_PASSWORD) => { await A('/admin/login'); await fill('#email', env.ADMIN_EMAIL); await fill('#password', pw); await nav(page.click('button[type=submit]')); };

await step(page, 'admin login page + wrong password message (401 expected)', async () => {
  await loginPw('wrong-password-123');
  if (!/غلط/.test(await text())) throw new Error('no error shown');
}, [/http 401/, /Failed to load resource.*401/]);
await step(page, 'password only -> 2FA enrolment (QR + key), /admin still locked', async () => {
  await loginPw();
  if (!/2fa\/setup/.test(page.url())) throw new Error('url ' + page.url());
  const svg = await page.$('.qr-box svg'); if (!svg) throw new Error('no QR');
  secret = (await page.$eval('.qr-secret', (e) => e.textContent)).replace(/\s/g, '');
  const s = await go(page, t, '/admin'); if (!/login/.test(page.url())) throw new Error('admin open without 2FA! ' + page.url());
  await A('/admin/2fa/setup');
});
await step(page, 'enrol: wrong code (401 expected), then right code -> recovery codes', async () => {
  await fill('#code', '000000'); await nav(page.click('button[type=submit]'));
  if (!/الكود غلط/.test(await text())) throw new Error('no wrong-code message');
  await fill('#code', totp.codeAt(secret, totp.currentStep())); await nav(page.click('button[type=submit]'));
  codes = await page.$$eval('.recovery-list li', (l) => l.map((x) => x.textContent.trim()));
  if (codes.length !== 10) throw new Error('codes ' + codes.length);
  await nav(page.click('a.btn--primary'));
  if (!/\/admin$/.test(page.url())) throw new Error('not on dashboard: ' + page.url());
  fs.writeFileSync('/tmp/qa-admin-state.json', JSON.stringify({ secret, codes }));
  return `${codes.length} recovery codes, landed ${page.url().replace(t.url, '')}`;
}, [/http 401/, /Failed to load resource.*401/]);
await step(page, 'dashboard shows stats', async () => { await expectOk('/admin'); if (!/إجمالي المبيعات/.test(await text())) throw new Error('no stats'); });
for (const p of ['/admin/orders', '/admin/orders?status=awaiting_transfer', '/admin/orders?q=%D8%A7%D8%AE%D8%AA%D8%A8%D8%A7%D8%B1', '/admin/products', '/admin/products?q=oversize', '/admin/products/new', '/admin/inventory', '/admin/customers', '/admin/coupons', '/admin/settings', '/admin/security', '/admin/audit']) {
  await step(page, `GET ${p}`, () => expectOk(p));
}
let transferId; let rejectId;
await step(page, 'orders list: filter toolbar submits', async () => {
  await A('/admin/orders'); await fill('.toolbar input[name=q]', 'اختبار'); await nav(page.click('.toolbar button[type=submit]'));
  const links = await page.$$eval('tbody tr a.mono', (a) => a.map((x) => x.getAttribute('href')));
  return `${links.length} orders listed`;
});
await step(page, 'find InstaPay + wallet QA orders', async () => {
  await A('/admin/orders?status=awaiting_transfer');
  const links = await page.$$eval('tbody tr a.mono', (a) => a.map((x) => x.getAttribute('href')));
  if (links.length < 2) throw new Error('awaiting_transfer orders: ' + links.length);
  transferId = links[0]; rejectId = links[1];
  return links.join(' ');
});
await step(page, 'order detail: receipt image loads over the tunnel (private route)', async () => {
  await A(transferId);
  const ok = await page.$eval('.proof-link img', (i) => new Promise((r) => (i.complete ? r(i.naturalWidth > 0) : (i.onload = () => r(true), i.onerror = () => r(false)))));
  if (!ok) throw new Error('receipt image failed to load');
});
await step(page, 'order detail: invoice page', async () => { await expectOk(transferId + '/invoice'); if (!(await page.$('[data-print]'))) throw new Error('no print btn'); });
await step(page, 'confirm transfer (button) -> status confirmed + paid', async () => {
  await A(transferId); await nav(page.click('form[action$="/status"] input[value="confirmed"] ~ button, form[action$="/status"] input[value="confirmed"] + input + button'));
  const b = await text(); if (!/مؤكد/.test(b)) throw new Error('not confirmed: ' + b.slice(0, 200));
});
await step(page, 'order: status dropdown, note, tracking', async () => {
  await A(transferId);
  await page.select('#status', 'processing'); await fill('#note', 'جاري التجهيز');
  await nav(page.click('form[action$="/status"] button[type=submit]:not([name])'));
  await A(transferId); await fill('#body', 'ملاحظة اختبار QA'); await nav(page.click('form[action$="/notes"] button[type=submit]'));
  await A(transferId); await fill('input[name=tracking_number]', 'TRK123456'); await nav(page.click('form[action$="/tracking"] button[type=submit]'));
  const b = await text(); if (!/ملاحظة اختبار QA/.test(b) || !/TRK123456/.test(await page.content())) throw new Error('note/tracking missing');
});
await step(page, 'reject transfer -> stock returned shown in movements', async () => {
  await A(rejectId); await nav(page.click('form[action$="/status"] input[value="rejected"] ~ button, form[action$="/status"] input[value="rejected"] + input + button'));
  const b = await text(); if (!/مرفوض/.test(b)) throw new Error('not rejected'); if (!/\+1|\+\d/.test(b)) throw new Error('no restock line');
});
let slug;
await step(page, 'create product (form) -> edit page', async () => {
  await A('/admin/products/new');
  await fill('#name', 'تيشيرت اختبار QA'); await fill('#sku', 'QA-TEST-001'); await fill('#slug', 'qa-test-tee');
  await page.select('#category_id', await page.$eval('#category_id option:not([value=""])', (o) => o.value));
  await fill('#base_price', '350'); await fill('#description', 'وصف تجريبي <b>QA</b>');
  await nav(page.click('form.panel button[type=submit]'));
  if (!/\/admin\/products\/\d+/.test(page.url())) throw new Error('url ' + page.url() + ' ' + (await text()).slice(0, 200));
  slug = page.url();
});
await step(page, 'product: upload image via the form, image loads', async () => {
  await (await page.$('input[type=file][name=images]')).uploadFile(png);
  await nav(page.click('form.upload-form button[type=submit]'));
  const ok = await page.$$eval('img[src^="/uploads/"]', (imgs) => imgs.length > 0);
  if (!ok) throw new Error('uploaded image not shown');
});
await step(page, 'product: edit fields, toggle status, delete', async () => {
  await fill('#base_price', '360'); await nav(page.click('form.panel button[type=submit]'));
  await nav(page.click('form[action$="/status"] button'));
  await nav(page.$eval('form[action$="/delete"]:not([action*="images"])', (f) => f.requestSubmit()));
  if (!/\/admin\/products$/.test(page.url())) throw new Error('after delete: ' + page.url());
});
await step(page, 'variant stock edit on an existing product + inventory page edit', async () => {
  await A('/admin/products'); const href = await page.$eval('tbody a[href^="/admin/products/"]', (a) => a.getAttribute('href'));
  await A(href);
  const form = await page.$('form.inline-form[action*="/variants/"]');
  await form.$eval('input[name=stock]', (e) => { e.value = '12'; }); await nav(form.$eval('button[type=submit]', (b) => b.click()));
  await A('/admin/inventory'); const f2 = await page.$('form.inline-form[action^="/admin/inventory/"]');
  await f2.$eval('input[name=stock]', (e) => { e.value = '15'; }); await nav(f2.$eval('button[type=submit]', (b) => b.click()));
  if (!/اتحدّث|المخزون/.test(await text())) throw new Error('no confirmation');
});
await step(page, 'coupons: create + toggle', async () => {
  await A('/admin/coupons'); await fill('#code', 'QATEST5'); await fill('#value', '5');
  await nav(page.click('form[action="/admin/coupons"] button[type=submit]'));
  if (!/QATEST5/.test(await text())) throw new Error('coupon not listed');
  await nav(page.$eval('form[action$="/toggle"] button', (b) => b.click()));
});
await step(page, 'settings: save (demo values stay demo)', async () => {
  await A('/admin/settings'); await nav(page.click('form[action="/admin/settings"] button[type=submit]'));
  if (!/اتحفظت|مفيش تغيير/.test(await text())) throw new Error('no save message');
});
await step(page, 'security: regenerate recovery codes with a TOTP code', async () => {
  await A('/admin/security'); await fill('#code', totp.codeAt(secret, totp.currentStep() + 1));
  await nav(page.click('form[action$="recovery-codes"] button[type=submit]'));
  const n = await page.$$eval('.recovery-list li', (l) => l.length); if (n !== 10) throw new Error('new codes ' + n);
  codes = await page.$$eval('.recovery-list li', (l) => l.map((x) => x.textContent.trim()));
  fs.writeFileSync('/tmp/qa-admin-state.json', JSON.stringify({ secret, codes }));
});
await step(page, 'logout, /admin locked again, login with a recovery code', async () => {
  await A('/admin'); await nav(page.click('form[action="/admin/logout"] button'));
  const s = await go(page, t, '/admin'); if (!/login/.test(page.url())) throw new Error('still logged in');
  await loginPw(); await fill('#code', codes[0]); await nav(page.click('button[type=submit]'));
  if (!/\/admin$/.test(page.url())) throw new Error('recovery login failed ' + page.url());
  if (!/باقي 9/.test(await text())) throw new Error('no recovery warning');
});
await step(page, 'session survives a server-side reload of pages (cookie works across navigations)', async () => {
  for (const p of ['/admin/orders', '/admin/products', '/admin/audit']) await expectOk(p);
  const audit = await text(); if (!/admin\.2fa\.enabled|admin\.2fa|2fa/.test(audit)) throw new Error('audit has no 2FA events');
});
for (const p of ['/admin','/admin/orders','/admin/products','/admin/products/new','/admin/inventory','/admin/customers','/admin/coupons','/admin/settings','/admin/security','/admin/audit']) {
  await step(page, 'mobile overflow ' + p, async () => { await A(p); const w = await page.evaluate(() => document.documentElement.scrollWidth); await page.screenshot({ path: '/downloads/vayro-shots/m' + p.replace(/\//g,'_') + '.png' }); if (w > 392) throw new Error('page width ' + w); return 'w=' + w; });
}
await page.screenshot({ path: '/downloads/vayro-shots/qa-admin-last.png' });
report();
await browser.close();
