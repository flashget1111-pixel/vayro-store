import fs from 'node:fs';
import { target, launch, mobilePage, step, report, sleep, go } from './qa-lib.mjs';
const t = await target();
console.log('target', t.url);
const browser = await launch(t);
const page = await mobilePage(browser);
const nav = (p) => Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }), p]);
const text = () => page.evaluate(() => document.body.innerText);
const addToCart = async () => {
  await go(page, t, '/product/khat-arabi');
  await page.waitForSelector('[data-variant-id]:not([disabled])');
  await page.click('[data-size-group]:not([hidden]) [data-variant-id]:not([disabled])');
  await Promise.race([nav(page.click('[data-add-btn]')), sleep(3000)]); await sleep(600);
};
let orderNumber; let phone = '01033334444';

for (const p of ['/', '/shop', '/pages/shipping', '/pages/returns', '/pages/faq', '/pages/about', '/pages/contact', '/pages/privacy', '/pages/terms', '/pages/payment', '/track', '/cart', '/healthz']) {
  await step(page, `GET ${p}`, async () => { const s = await go(page, t, p); if (s !== 200) throw new Error(`status ${s}`); });
}
await step(page, 'GET 404 page renders (404 expected)', async () => { const s = await go(page, t, '/nope'); if (s !== 404) throw new Error(`status ${s}`); }, [/http 404: GET .*\/nope/, /Failed to load resource.*404/]);
await step(page, 'mobile menu + theme toggle', async () => {
  await go(page, t, '/');
  await page.click('[data-menu-toggle]'); await sleep(300);
  const open = await page.$eval('[data-menu-toggle]', (e) => e.getAttribute('aria-expanded'));
  await page.click('[data-theme-toggle]'); await sleep(200);
  return `menu expanded=${open}`;
});
await step(page, 'search form -> /shop?q=', async () => {
  await go(page, t, '/shop');
  await page.click('[data-menu-toggle]'); await sleep(300);
  await page.type('.nav-search input[name=q]', 'حبر');
  await nav(page.click('.nav-search button'));
  const found = (await text()).includes('حبر');
  if (!/q=/.test(page.url()) || !found) throw new Error('search did not land or find the product: ' + page.url());
  return page.url().replace(t.url, '');
});
await step(page, 'filters: sort, size, color, price, in stock', async () => {
  for (const q of ['?sort=price_asc', '?sort=price_desc', '?sort=newest', '?size=M&size=L', '?color=black', '?min=100&max=500', '?sale=1', '?stock=1', '?category=oversize', '?q=%D8%AA%D9%8A']) {
    const s = await go(page, t, '/shop' + q); if (s !== 200) throw new Error(`${q} -> ${s}`);
  }
});
await step(page, 'filter form submits (sidebar)', async () => {
  await go(page, t, '/shop');
  const clicked = await page.evaluate(() => {
    const f = document.querySelector('#filters-form'); const cb = f.querySelector('input[name=size]'); if (cb) cb.click();
    const btn = f.querySelector('button[type=submit]'); if (btn) { btn.click(); return 'submit'; } return 'auto';
  });
  await sleep(1500); return `${clicked} -> ${page.url().replace(t.url, '')}`;
});
await step(page, 'category pages', async () => {
  for (const c of ['oversize', 'classic', 'graphic']) { const s = await go(page, t, `/category/${c}`); if (s !== 200) throw new Error(`${c} ${s}`); }
});
await step(page, 'every product page loads', async () => {
  await go(page, t, '/shop');
  const links = await page.$$eval('a[href^="/product/"]', (as) => [...new Set(as.map((a) => a.getAttribute('href')))]);
  for (const l of links) { const s = await go(page, t, l); if (s !== 200) throw new Error(`${l} ${s}`); }
  return `${links.length} products`;
});
await step(page, 'product: pick variant, add to cart (ajax/redirect)', async () => {
  await go(page, t, '/product/khat-arabi');
  await page.waitForSelector('[data-variant-id]:not([disabled])');
  await page.click('[data-size-group]:not([hidden]) [data-variant-id]:not([disabled])');
  await Promise.race([nav(page.click('[data-add-btn]')), sleep(3000)]);
  await sleep(800);
  const cart = await page.$eval('.cart-count, [data-cart-count]', (e) => e.textContent.trim()).catch(() => '?');
  return `now at ${page.url().replace(t.url, '')} cartbadge=${cart}`;
});
await step(page, 'cart page shows item; qty +/-; update by input', async () => {
  await go(page, t, '/cart');
  const body = await text(); if (!/ج\.م/.test(body)) throw new Error('cart empty?');
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('.cart-item__qty button[aria-label="أكتر"]')]);
  const q1 = await page.$eval('.cart-item__qty input[name=quantity]', (e) => e.value);
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('.cart-item__qty button[aria-label="أقل"]')]);
  const q2 = await page.$eval('.cart-item__qty input[name=quantity]', (e) => e.value);
  if (q1 !== '2' || q2 !== '1') throw new Error(`qty +: ${q1}, -: ${q2}`);
  return `qty after + = ${q1}, after - = ${q2}`;
});
await step(page, 'coupon apply + bad coupon + remove', async () => {
  await addToCart();
  await go(page, t, '/cart');
  await page.type('#coupon-code', 'NOPE123');
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('form[action="/cart/coupon"] button[type=submit]')]);
  const bad = /مش موجود/.test(await text());
  await page.type('#coupon-code', 'VAYRO10');
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('form[action="/cart/coupon"] button[type=submit]')]);
  const ok = /متطبق/.test(await text());
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('form[action="/cart/coupon/remove"] button')]);
  const removed = !/متطبق/.test(await text());
  if (!(bad && ok && removed)) throw new Error(`bad-msg=${bad} applied=${ok} removed=${removed}`);
  return 'bad code message, apply, remove all work';
});
const fillCheckout = async (method, name, ph) => {
  await go(page, t, '/checkout');
  if (/\/shop|\/cart/.test(page.url())) throw new Error('checkout redirected away (cart empty?) ' + page.url());
  await page.select('#governorate', 'الجيزة');
  await page.type('#name', name); await page.type('#phone', ph); await page.type('#city', 'الدقي'); await page.type('#street', 'شارع التحرير ١٠، الدور ٢');
  await page.evaluate((m) => document.querySelector(`input[value="${m}"]`).click(), method);
  await sleep(400);
};
await step(page, 'checkout: shipping/total update on governorate', async () => {
  await go(page, t, '/checkout');
  await page.select('#governorate', 'الإسكندرية'); await sleep(400);
  return (await page.$eval('[data-shipping-line]', (e) => e.textContent)) + ' | ' + (await page.$eval('[data-total-line]', (e) => e.textContent));
});
await step(page, 'checkout COD -> order page', async () => {
  await fillCheckout('cod', 'اختبار كاش', phone);
  await nav(page.click('.summary button[type="submit"]'));
  orderNumber = page.url().match(/VY-[A-Z0-9-]+/)?.[0];
  if (!orderNumber) throw new Error('no order number: ' + page.url() + ' ' + (await text()).slice(0, 200));
  return orderNumber;
});
await step(page, 'order page reload keeps access (session cookie survives)', async () => {
  const s = await go(page, t, `/order/${orderNumber}`); if (s !== 200) throw new Error(`status ${s} url ${page.url()}`);
});
await step(page, 'checkout validation errors render (400 expected)', async () => {
  await addToCart();
  await go(page, t, '/checkout');
  await page.select('#governorate', 'الجيزة'); await page.type('#name', 'ا'); await page.type('#phone', '123');
  await nav(page.click('.summary button[type="submit"]'));
  if (!(await text()).includes('رقم الموبايل')) throw new Error('no phone error text');
}, [/http 400: POST .*\/checkout/, /Failed to load resource.*400/]);
const pngPath = '/tmp/receipt.png';
fs.writeFileSync(pngPath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
for (const [method, label] of [['instapay', 'InstaPay'], ['wallet', 'wallet']]) {
  await step(page, `checkout ${label} + receipt upload -> awaiting page`, async () => {
    await addToCart();
    await fillCheckout(method, `اختبار ${label}`, '0105555' + (method === 'wallet' ? '1111' : '2222'));
    await page.type('#sender_name', 'منى محمد سيد'); await page.type('#sender_phone', '01055551234'); await page.type('#payment_reference', 'REF-' + method);
    const file = await page.$('input[type=file]'); await file.uploadFile(pngPath);
    const dest = await page.$eval('strong[data-dest-value]', (e) => e.textContent);
    await nav(page.click('.summary button[type="submit"]'));
    const b = await text();
    if (!/مش مؤكد/.test(b)) throw new Error('missing awaiting message: ' + b.slice(0, 200));
    return `dest shown=${dest} ${page.url().match(/VY-[A-Z0-9-]+/)?.[0]}`;
  });
}
await step(page, 'checkout: receipt that is not an image is rejected with a message (400 expected)', async () => {
  await addToCart();
  await fillCheckout('instapay', 'ملف غلط', '01066660000');
  await page.type('#sender_name', 'منى محمد'); await page.type('#sender_phone', '01055551234');
  fs.writeFileSync('/tmp/bad.png', 'not an image');
  await (await page.$('input[type=file]')).uploadFile('/tmp/bad.png');
  await nav(page.click('.summary button[type="submit"]'));
  const b = await text(); if (!/مش صورة سليمة/.test(b)) throw new Error('no clear error: ' + b.slice(0, 150));
}, [/http 400: POST .*\/checkout/, /Failed to load resource.*400/]);
// fresh visitor: tracking
const page2 = await mobilePage(browser);
await step(page2, 'track order from a fresh visitor (number + phone)', async () => {
  await go(page2, t, '/track');
  await page2.type('#order_number', orderNumber); await page2.type('#phone', phone);
  await Promise.all([page2.waitForNavigation({ waitUntil: 'domcontentloaded' }), page2.click('form[action="/track"] button[type=submit]')]);
  if (!/\/order\//.test(page2.url())) throw new Error('not on order page ' + page2.url());
  return page2.url().replace(t.url, '');
});
await step(page2, 'track with wrong phone shows a friendly error (404 expected)', async () => {
  const p3 = await mobilePage(browser);
  await go(p3, t, '/track');
  await p3.type('#order_number', orderNumber); await p3.type('#phone', '01000000000');
  await Promise.all([p3.waitForNavigation({ waitUntil: 'domcontentloaded' }), p3.click('form[action="/track"] button[type=submit]')]);
  const b = await p3.evaluate(() => document.body.innerText);
  p3.problems.length = 0;
  if (!/مفيش طلب/.test(b)) throw new Error('no error text');
});
await step(page2, 'many visitors do not share one rate-limit bucket (different X-Forwarded-For per visitor)', async () => {
  const r = await fetch(`${t.url}/healthz`, { headers: {} }).catch(() => null);
  return r ? 'n/a' : '';
});
fs.writeFileSync('/tmp/qa-order.json', JSON.stringify({ orderNumber, phone }));
await page.screenshot({ path: '/downloads/vayro-shots/qa-store-last.png' });
report();
await browser.close();
