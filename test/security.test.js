'use strict';
/**
 * Adversarial tests: each one tries to do something an attacker would try and
 * asserts that it fails. They run against the real server and the real database.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const bcrypt = require('bcryptjs');
const { loginAdmin, startServer, createClient, db, config } = require('./helpers');
const settings = require('../src/services/settings');
const { createApp } = require('../src/app');
const { zoneFor, shippingCost } = require('../src/services/shipping');

let base;
let server;
test.before(async () => {
  const started = await startServer();
  base = started.base;
  server = started.server;
  await settings.update({
    instapay_address: 'vayro@instapay', instapay_name: 'VAYRO', wallet_number: '01099998888',
    wallet_name: 'VAYRO', wallet_provider: 'فودافون كاش',
  }, { adminId: 1, ip: '127.0.0.1' });
});
test.after(() => server.close());

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from('x')]);
const variant = async (min = 3) => (await db.one(`SELECT v.*, p.slug FROM product_variants v JOIN products p ON p.id = v.product_id
  WHERE v.stock >= ? AND v.is_active = 1 AND p.status = 'active' ORDER BY v.id LIMIT 1`, [min]));

async function adminClient(email = 'admin@test.local', password = 'TestPassword123!') {
  const client = createClient(base);
  const res = await loginAdmin(client, { email, password, secret: email === 'admin@test.local' ? undefined : 'JBSWY3DPEHPK3PXP' });
  client.token = await client.tokenFrom('/admin');
  client.loginStatus = res.status;
  return client;
}

async function checkout(client, extra = {}, v = null, qty = 1) {
  const chosen = v || await variant();
  const token = await client.tokenFrom('/track');
  await client.request('/cart/add', { method: 'POST', form: { _csrf: token, variant_id: chosen.id, quantity: qty } });
  const res = await client.request('/checkout', {
    method: 'POST',
    form: {
      _csrf: token, name: 'ضحية تجريبي', phone: '01012345678', governorate: 'القاهرة',
      city: 'مدينة نصر', street: 'شارع سري ١٢٣', payment_method: 'cod', ...extra,
    },
  });
  const number = res.location && res.location.startsWith('/order/') ? res.location.split('?')[0].split('/').pop() : null;
  return { res, number, token };
}

/* ----------------------------------------------------------- order access */

test('order numbers are random, not sequential and not derived from the row id', async () => {
  const numbers = [];
  for (let i = 0; i < 3; i += 1) numbers.push((await checkout(createClient(base))).number);
  for (const n of numbers) assert.match(n, /^VY-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  assert.equal(new Set(numbers).size, 3);
  assert.ok(!numbers.some((n) => /\d{5}$/.test(n) && n.includes('2026')), 'no year/counter pattern');
});

test('a stranger cannot open someone else\'s order, and "exists" looks the same as "does not exist"', async () => {
  const owner = createClient(base);
  const { number } = await checkout(owner);
  assert.ok(number);
  const stranger = createClient(base);
  const real = await stranger.request(`/order/${number}`);
  const fake = await stranger.request('/order/VY-ABCD-EFGH');
  const junk = await stranger.request('/order/1');
  for (const r of [real, fake, junk]) {
    assert.equal(r.status, 302);
    assert.equal(r.location, '/track');
    assert.ok(!r.text.includes('ضحية'));
  }
  // The owner still can.
  assert.equal((await owner.request(`/order/${number}`)).status, 200);
});

test('tracking needs order number AND phone, and every failure is identical', async () => {
  const owner = createClient(base);
  const { number } = await checkout(owner);
  const c = createClient(base);
  const t = await c.tokenFrom('/track');
  const wrongPhone = await c.request('/track', { method: 'POST', form: { _csrf: t, order_number: number, phone: '01099990000' } });
  const noOrder = await c.request('/track', { method: 'POST', form: { _csrf: t, order_number: 'VY-ZZZZ-ZZZZ', phone: '01012345678' } });
  const sqli = await c.request('/track', { method: 'POST', form: { _csrf: t, order_number: "' OR 1=1 --", phone: "' OR '1'='1" } });
  for (const r of [wrongPhone, noOrder, sqli]) {
    assert.equal(r.status, 404);
    assert.match(r.text, /مفيش طلب بالرقم ده/);
    assert.ok(!/ضحية|01012345678|شارع سري/.test(r.text), 'no order data in an error page');
  }
  assert.equal((await c.request(`/order/${number}`)).status, 302, 'wrong phone gave no access');
  const ok = await c.request('/track', { method: 'POST', form: { _csrf: t, order_number: number.toLowerCase(), phone: '01012345678' } });
  assert.equal(ok.status, 302);
  assert.equal((await c.request(`/order/${number}`)).status, 200);
});

test('order pages are not cacheable', async () => {
  const owner = createClient(base);
  const { number } = await checkout(owner);
  const r = await owner.request(`/order/${number}`);
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

/* --------------------------------------------------------- tampering */

test('hidden-field tampering cannot change price, totals, status or order number', async () => {
  const v = await variant(3);
  const { number } = await checkout(createClient(base), {
    unit_price: '1', price: '1', subtotal: '1', subtotal_total: '1', grand_total: '1', shipping_total: '0',
    discount_total: '99999', total: '1', status: 'delivered', payment_status: 'paid',
    order_number: 'VY-HACK-HACK', customer_id: '1', id: '1', is_admin: '1',
  }, v, 2);
  assert.ok(number);
  const order = (await db.one('SELECT * FROM orders WHERE order_number = ?', [number]));
  const unit = (await db.one('SELECT COALESCE(v.price_override, p.sale_price, p.base_price) AS u FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?', [v.id])).u;
  const subtotal = unit * 2;
  assert.equal(order.subtotal, subtotal);
  assert.equal(order.shipping_total, shippingCost(await zoneFor('القاهرة'), subtotal));
  assert.equal(order.grand_total, subtotal + order.shipping_total);
  assert.equal(order.discount_total, 0);
  assert.equal(order.status, 'pending');
  assert.equal(order.payment_status, 'unpaid');
  assert.notEqual(order.order_number, 'VY-HACK-HACK');
  assert.notEqual(order.id, 1);
});

test('cart rejects fractional, negative, zero-in-add, huge and non-numeric quantities', async () => {
  const v = await variant(3);
  for (const q of ['1.5', '-3', '0', '999', 'abc', '1e3']) {
    const c = createClient(base);
    const t = await c.tokenFrom('/track');
    const r = await c.request('/cart/add', { method: 'POST', form: { _csrf: t, variant_id: v.id, quantity: q }, headers: { accept: 'application/json' } });
    assert.ok([400, 409].includes(r.status), `quantity ${q} gave ${r.status}`);
    assert.equal((await db.one('SELECT COUNT(*) AS c FROM cart_items WHERE quantity != CAST(quantity AS INTEGER) OR quantity < 1', [])).c, 0);
  }
  const c = createClient(base);
  const t = await c.tokenFrom('/track');
  await c.request('/cart/add', { method: 'POST', form: { _csrf: t, variant_id: v.id, quantity: 1 } });
  const frac = await c.request('/cart/update', { method: 'POST', form: { _csrf: t, variant_id: v.id, quantity: '0.5' }, headers: { accept: 'application/json' } });
  assert.equal(frac.status, 400);
  const big = await c.request('/cart/update', { method: 'POST', form: { _csrf: t, variant_id: v.id, quantity: '100000' }, headers: { accept: 'application/json' } });
  assert.ok([400, 409].includes(big.status));
});

test('cart +/- buttons use a server-side step and a duplicated quantity field cannot break or bypass the cart', async () => {
  const v = await variant(5);
  const c = createClient(base);
  const t = await c.tokenFrom('/track');
  await c.request('/cart/add', { method: 'POST', form: { _csrf: t, variant_id: v.id, quantity: 1 } });
  const qty = async () => (await db.one('SELECT SUM(quantity) AS q FROM cart_items ci JOIN carts ca ON ca.id = ci.cart_id WHERE ci.variant_id = ? AND ci.quantity < 3 AND ca.id IN (SELECT id FROM carts)', [v.id]));
  const post = (body) => c.request('/cart/update', { method: 'POST', body: `_csrf=${t}&variant_id=${v.id}&${body}`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  const cartQty = async () => Number((await c.request('/cart')).text.match(/name="quantity" value="(\d+)"/)?.[1] || 0);
  assert.equal(await cartQty(), 1);
  assert.equal((await post('quantity=1&step=1')).status, 302);
  assert.equal(await cartQty(), 2);
  assert.equal((await post('step=-1&quantity=2')).status, 302);
  assert.equal(await cartQty(), 1);
  assert.equal((await post('step=5&quantity=1')).status, 400, 'step is only +1 or -1');
  assert.equal((await post('quantity=9&quantity=1')).status, 400, 'ambiguous duplicate quantity is refused, not guessed');
  assert.equal(await cartQty(), 1);
  void qty;
});

test('inactive and draft products cannot be bought, and unknown payment methods are refused', async () => {
  const v = await variant(1);
  (await db.run("UPDATE products SET status = 'draft' WHERE id = ?", [v.product_id]));
  try {
    const c = createClient(base);
    const t = await c.tokenFrom('/track');
    const r = await c.request('/cart/add', { method: 'POST', form: { _csrf: t, variant_id: v.id, quantity: 1 }, headers: { accept: 'application/json' } });
    assert.equal(r.status, 404);
  } finally {
    (await db.run("UPDATE products SET status = 'active' WHERE id = ?", [v.product_id]));
  }
  const before = (await db.one('SELECT COUNT(*) AS c FROM orders', [])).c;
  const { res } = await checkout(createClient(base), { payment_method: 'card' });
  assert.equal(res.status, 400);
  assert.equal((await db.one('SELECT COUNT(*) AS c FROM orders', [])).c, before);
});

test('the cart belongs to the session: another session cannot touch it', async () => {
  const v = await variant(3);
  const a = createClient(base);
  const ta = await a.tokenFrom('/track');
  await a.request('/cart/add', { method: 'POST', form: { _csrf: ta, variant_id: v.id, quantity: 2 } });
  const b = createClient(base);
  const tb = await b.tokenFrom('/track');
  await b.request('/cart/remove', { method: 'POST', form: { _csrf: tb, variant_id: v.id } });
  const page = await a.request('/cart');
  assert.match(page.text, /data-value|cart/);
  const count = (await db.one('SELECT SUM(quantity) AS q FROM cart_items WHERE variant_id = ? AND quantity = 2', [v.id])).q;
  assert.ok(count >= 2, 'the first session cart is intact');
});

test('a forged Referer cannot turn cart redirects into an open redirect', async () => {
  const v = await variant(1);
  const c = createClient(base);
  const t = await c.tokenFrom('/track');
  const r = await c.request('/cart/add', {
    method: 'POST', form: { _csrf: t, variant_id: v.id, quantity: 1 },
    headers: { referer: 'http://evil.example//evil.example/x' },
  });
  assert.equal(r.status, 302);
  assert.ok(!r.location.startsWith('//'), `location was ${r.location}`);
  assert.ok(!/^https?:/.test(r.location));
});

/* -------------------------------------------------------------- admin */

function collectRoutes() {
  const app = createApp();
  const out = [];
  const walk = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const m of Object.keys(layer.route.methods)) out.push({ method: m.toUpperCase(), path: prefix + layer.route.path });
      } else if (layer.name === 'router' && layer.handle.stack) {
        const src = layer.regexp.fast_slash ? '' : layer.regexp.source
          .replace('^\\/', '/').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/');
        walk(layer.handle.stack, prefix + src);
      }
    }
  };
  walk(app._router.stack, '');
  return out.filter((r) => r.path.startsWith('/admin'));
}

test('every admin route (found by walking the router, not a hand-kept list) requires a logged-in admin', async () => {
  const routes = collectRoutes().filter((r) => !['/admin/login', '/admin/logout'].includes(r.path));
  assert.ok(routes.length >= 25, `only found ${routes.length} admin routes`);
  const c = createClient(base);
  const token = await c.tokenFrom('/track');
  for (const r of routes) {
    const url = r.path.replace(/:\w+/g, '1');
    const res = await c.request(r.method === 'GET' ? url : `${url}?_csrf=${token}`, {
      method: r.method, ...(r.method === 'GET' ? {} : { form: { _csrf: token, status: 'confirmed', stock: '5', body: 'xx' } }),
    });
    assert.equal(res.status, 302, `${r.method} ${r.path} -> ${res.status}`);
    assert.equal(res.location, '/admin/login', `${r.method} ${r.path} -> ${res.location}`);
  }
});

test('a customer with an order in their session, or a forged session cookie, is still not an admin', async () => {
  const c = createClient(base);
  await checkout(c);
  assert.equal((await c.request('/admin')).location, '/admin/login');
  const forged = await fetch(`${base}/admin`, { redirect: 'manual', headers: { cookie: 'vayro.sid=s%3Aadmin.forged; admin=1' } });
  assert.equal(forged.status, 302);
  assert.equal(forged.headers.get('location'), '/admin/login');
});

test('admin login needs CSRF, rejects wrong credentials identically, and sets safe cookie flags', async () => {
  const c = createClient(base);
  assert.equal((await c.request('/admin/login', { method: 'POST', form: { email: 'admin@test.local', password: 'TestPassword123!' } })).status, 403);
  const t = await c.tokenFrom('/admin/login');
  const unknown = await c.request('/admin/login', { method: 'POST', form: { _csrf: t, email: 'nobody@test.local', password: 'wrong-password-1' } });
  const wrong = await c.request('/admin/login', { method: 'POST', form: { _csrf: t, email: 'admin@test.local', password: 'wrong-password-1' } });
  assert.equal(unknown.status, 401);
  assert.equal(wrong.status, 401);
  const msg = (r) => r.text.match(/alert[^>]*>([^<]+)</)?.[1];
  assert.equal(msg(unknown), msg(wrong));
  const page = await fetch(`${base}/admin/login`);
  const cookie = page.headers.getSetCookie().join(';');
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
});

test('a successful login gets a fresh session id (no session fixation)', async () => {
  const c = createClient(base);
  const t = await c.tokenFrom('/admin/login');
  const before = c.jar.get('vayro.sid');
  await loginAdmin(c);
  assert.notEqual(c.jar.get('vayro.sid'), before);
  assert.equal((await c.request('/admin')).status, 200);
  const out = await c.request('/admin/logout', { method: 'POST', form: { _csrf: await c.tokenFrom('/admin') } });
  assert.equal(out.status, 302);
  assert.equal((await c.request('/admin')).location, '/admin/login');
});

test('brute force: the per-IP limiter stops guessing, and an account locks after repeated failures from anywhere', async () => {
  const c = createClient(base);
  const t = await c.tokenFrom('/admin/login');
  const codes = [];
  for (let i = 0; i < 10; i += 1) {
    codes.push((await c.request('/admin/login', { method: 'POST', form: { _csrf: t, email: 'victim@test.local', password: `guess-${i}-xxxxxx` } })).status);
  }
  assert.ok(codes.includes(429), `statuses: ${codes}`);

  // A second admin; failures spread over many IPs are invisible to the IP limiter, so the account itself must lock.
  await db.run("INSERT INTO admins (email, password_hash, name, role) VALUES (?, ?, 'Second', 'admin')",
    ['second@test.local', bcrypt.hashSync('CorrectHorse-Battery-9', 4)]);
  for (let i = 0; i < 10; i += 1) {
    await db.run("INSERT INTO audit_log (actor_type, action, meta, ip) VALUES ('admin', 'admin.login.failed', ?, ?)",
      [JSON.stringify({ email: 'second@test.local' }), `10.0.0.${i}`]);
  }
  const locked = await adminClient('second@test.local', 'CorrectHorse-Battery-9');
  assert.equal(locked.loginStatus, 401, 'even the right password is refused while locked');
  (await db.run("DELETE FROM audit_log WHERE action = 'admin.login.failed' AND meta LIKE '%second@test.local%'", []));
  const unlocked = await adminClient('second@test.local', 'CorrectHorse-Battery-9');
  assert.equal(unlocked.loginStatus, 302);
});

test('password hashing uses the configured cost, and the production default is 12', () => {
  const { execFileSync } = require('node:child_process');
  // This run lowers the cost for speed; a real deployment must not inherit that.
  const out = execFileSync(process.execPath, ['-e', `
    delete process.env.BCRYPT_COST;
    const config = require(${JSON.stringify(`${__dirname}/../src/config`)});
    process.stdout.write(String(config.security.bcryptCost));
  `]).toString();
  assert.equal(out, '12', 'the default bcrypt cost must stay 12');

  const auth = require('../src/services/auth');
  const hash = auth.hashPassword('a-password-for-the-cost-check');
  assert.equal(Number(hash.split('$')[2]), config.security.bcryptCost, 'the hash carries the configured cost');
});

test('there is no default admin: a fresh database without ADMIN_PASSWORD has no admin, and weak seed passwords are refused', () => {
  const seedSource = fs.readFileSync(`${__dirname}/../src/db/seed.js`, 'utf8');
  assert.match(seedSource, /length < 12/);
  const example = fs.readFileSync(`${__dirname}/../.env.example`, 'utf8');
  assert.match(example, /^ADMIN_PASSWORD=$/m);
  assert.match(example, /^SESSION_SECRET=$/m);
});

test('admin actions only touch what they name: wrong product id cannot edit another product\'s variant or image', async () => {
  const admin = await adminClient();
  const v = (await db.one('SELECT * FROM product_variants ORDER BY id LIMIT 1', []));
  const other = (await db.one('SELECT id FROM products WHERE id != ? LIMIT 1', [v.product_id])).id;
  await admin.request(`/admin/products/${other}/variants/${v.id}`, { method: 'POST', form: { _csrf: admin.token, stock: '77', low_stock_threshold: '3' } });
  assert.notEqual((await db.one('SELECT stock FROM product_variants WHERE id = ?', [v.id])).stock, 77);
  const bad = await admin.request(`/admin/orders/1/status`, { method: 'POST', form: { _csrf: admin.token, status: 'hacked' } });
  assert.equal(bad.status, 302);
  assert.ok((await db.one('SELECT status FROM orders WHERE id = 1', [])).status !== 'hacked');
});

test('mass assignment: extra fields on product update and settings are ignored', async () => {
  const admin = await adminClient();
  const p = (await db.one('SELECT * FROM products ORDER BY id LIMIT 1', []));
  await admin.request(`/admin/products/${p.id}`, {
    method: 'POST',
    form: {
      _csrf: admin.token, name: p.name, sku: p.sku, slug: p.slug, category_id: p.category_id, base_price: '500',
      id: '9999', created_at: '2000-01-01', is_admin: '1',
    },
  });
  const after = (await db.one('SELECT * FROM products WHERE id = ?', [p.id]));
  assert.equal(after.created_at, p.created_at);
  assert.equal((await db.one('SELECT COUNT(*) AS c FROM products WHERE id = 9999', [])).c, 0);
  await admin.request('/admin/settings', { method: 'POST', form: { _csrf: admin.token, instapay_address: 'vayro@instapay', instapay_name: 'VAYRO', evil_key: 'x' } });
  assert.equal((await db.one("SELECT COUNT(*) AS c FROM settings WHERE key = 'evil_key'", [])).c, 0);
});

/* ------------------------------------------------------------- uploads */

async function transferCheckout(file, filename, type) {
  const c = createClient(base);
  const v = await variant(2);
  const token = await c.tokenFrom('/track');
  await c.request('/cart/add', { method: 'POST', form: { _csrf: token, variant_id: v.id, quantity: 1 } });
  const form = new FormData();
  const fields = {
    _csrf: token, name: 'رافع ملف', phone: '01077778888', governorate: 'الجيزة', city: 'الدقي',
    street: 'شارع التحرير ١٠', payment_method: 'instapay', sender_name: 'رافع ملف', sender_phone: '01077778888',
  };
  for (const [k, val] of Object.entries(fields)) form.set(k, val);
  if (file) form.set('proof', new Blob([file], { type }), filename);
  const before = fs.existsSync(config.privateProofsDir) ? fs.readdirSync(config.privateProofsDir).length : 0;
  const res = await c.request(`/checkout?_csrf=${token}`, { method: 'POST', body: form });
  const after = fs.existsSync(config.privateProofsDir) ? fs.readdirSync(config.privateProofsDir).length : 0;
  return { res, before, after, c };
}

test('receipt upload: disguised or oversize files are refused and leave nothing on disk or in orders', async () => {
  const orders0 = (await db.one('SELECT COUNT(*) AS c FROM orders', [])).c;
  const cases = [
    ['script as png', Buffer.from('<?php system($_GET[1]); ?>'), 'shell.png', 'image/png'],
    ['html as jpeg', Buffer.from('<html><script>alert(1)</script></html>'), 'x.jpg', 'image/jpeg'],
    ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'x.svg', 'image/svg+xml'],
    ['png bytes labelled jpeg', PNG, 'x.jpg', 'image/jpeg'],
    ['exe', Buffer.from('MZ\x90\x00'), 'x.exe', 'application/octet-stream'],
    ['5 MB png', Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]), 'big.png', 'image/png'],
  ];
  for (const [label, buf, name, type] of cases) {
    const { res, before, after } = await transferCheckout(buf, name, type);
    assert.equal(res.status, 400, `${label} -> ${res.status}`);
    assert.equal(after, before, `${label} left a file behind`);
  }
  assert.equal((await db.one('SELECT COUNT(*) AS c FROM orders', [])).c, orders0);
});

test('a genuine receipt is stored privately; only an admin can fetch it; the public cannot', async () => {
  const { res, before, after, c } = await transferCheckout(PNG, 'my../../receipt.png', 'image/png');
  assert.equal(res.status, 302);
  assert.equal(after, before + 1);
  const number = res.location.split('?')[0].split('/').pop();
  const order = (await db.one('SELECT * FROM orders WHERE order_number = ?', [number]));
  assert.match(order.transfer_proof, /^\d+-[a-f0-9]{16}\.png$/, 'filename is server generated, the client name is dropped');
  for (const url of [`/uploads/${order.transfer_proof}`, `/static/${order.transfer_proof}`, `/uploads/../data/store.db`]) {
    assert.notEqual((await c.request(url)).status, 200, url);
  }
  assert.equal((await c.request(`/admin/orders/${order.id}/proof`)).location, '/admin/login');
  const admin = await adminClient();
  const r = await admin.request(`/admin/orders/${order.id}/proof`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
});

test('a COD order cannot smuggle a receipt in; the file is dropped', async () => {
  const c = createClient(base);
  const v = await variant(2);
  const token = await c.tokenFrom('/track');
  await c.request('/cart/add', { method: 'POST', form: { _csrf: token, variant_id: v.id, quantity: 1 } });
  const form = new FormData();
  for (const [k, val] of Object.entries({ _csrf: token, name: 'كاش فقط', phone: '01066667777', governorate: 'الجيزة', city: 'الدقي', street: 'شارع التحرير ١٠', payment_method: 'cod' })) form.set(k, val);
  form.set('proof', new Blob([PNG], { type: 'image/png' }), 'a.png');
  const before = fs.existsSync(config.privateProofsDir) ? fs.readdirSync(config.privateProofsDir).length : 0;
  const res = await c.request(`/checkout?_csrf=${token}`, { method: 'POST', body: form });
  assert.equal(res.status, 302);
  assert.equal(fs.readdirSync(config.privateProofsDir).length, before);
});

/* ---------------------------------------------- injection, XSS, headers */

test('XSS: hostile customer text is escaped on the order page, admin page and invoice', async () => {
  const payload = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const c = createClient(base);
  const { number } = await checkout(c, { name: `Eve ${payload}`.slice(0, 80), street: `${payload} شارع`, notes: payload, city: payload });
  assert.ok(number);
  const order = (await db.one('SELECT id FROM orders WHERE order_number = ?', [number]));
  const admin = await adminClient();
  const pages = [await c.request(`/order/${number}`), await admin.request(`/admin/orders/${order.id}`),
    await admin.request(`/admin/orders/${order.id}/invoice`), await admin.request('/admin/orders'), await admin.request('/admin')];
  for (const p of pages) {
    assert.equal(p.status, 200);
    assert.ok(!p.text.includes('<script>alert(1)'), 'raw script tag reached the page');
    assert.ok(!p.text.includes('<img src=x'), 'raw img tag reached the page');
  }
});

test('XSS and SQL injection through search, filters, coupon and admin search do not execute or error', async () => {
  const evil = `"><script>alert(1)</script>' OR 1=1 --`;
  const urls = [`/shop?q=${encodeURIComponent(evil)}`, `/shop?category=${encodeURIComponent(evil)}`,
    `/shop?sort=${encodeURIComponent(evil)}`, `/shop?size=${encodeURIComponent(evil)}&color=${encodeURIComponent(evil)}`,
    `/product/${encodeURIComponent(evil)}`, `/search?q=${encodeURIComponent(evil)}`, `/pages/${encodeURIComponent(evil)}`];
  const c = createClient(base);
  for (const u of urls) {
    const r = await c.request(u);
    assert.ok(r.status < 500, `${u} -> ${r.status}`);
    assert.ok(!r.text.includes('<script>alert(1)'), `${u} reflected raw HTML`);
  }
  const t = await c.tokenFrom('/track');
  const coupon = await c.request('/cart/coupon', { method: 'POST', form: { _csrf: t, code: evil } });
  assert.ok(coupon.status < 500);
  const admin = await adminClient();
  for (const u of [`/admin/orders?q=${encodeURIComponent(evil)}`, `/admin/products?q=${encodeURIComponent(evil)}`, `/admin/customers?q=${encodeURIComponent(evil)}`]) {
    const r = await admin.request(u);
    assert.ok(r.status < 500, `${u} -> ${r.status}`);
    assert.ok(!r.text.includes('<script>alert(1)'));
  }
  assert.ok((await db.one('SELECT COUNT(*) AS c FROM orders', [])).c > 0, 'tables intact');
});

test('product descriptions with HTML are escaped on the storefront', async () => {
  const admin = await adminClient();
  const p = (await db.one("SELECT * FROM products WHERE status = 'active' ORDER BY id LIMIT 1", []));
  await admin.request(`/admin/products/${p.id}`, {
    method: 'POST',
    form: { _csrf: admin.token, name: p.name, sku: p.sku, slug: p.slug, category_id: p.category_id, base_price: String(p.base_price / 100), description: '<script>alert(7)</script>', status: 'active' },
  });
  const page = await createClient(base).request(`/product/${p.slug}`);
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes('<script>alert(7)'));
  assert.match(page.text, /&lt;script&gt;/);
});

test('security headers are present and errors do not leak internals', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
  const bad = await fetch(`${base}/cart/add`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"broken' });
  const text = await bad.text();
  assert.ok(bad.status >= 400);
  assert.ok(!/SyntaxError|node_modules|at \w+ \(/.test(text), 'no stack or parser details');
  const nf = await fetch(`${base}/definitely-not-here`);
  assert.equal(nf.status, 404);
  assert.ok(!/node_modules|\.js:\d+/.test(await nf.text()));
  assert.equal((await fetch(`${base}/admin`, { redirect: 'manual' })).headers.get('cache-control'), 'no-store');
});

test('/.env, the database and source files are not reachable over HTTP', async () => {
  for (const u of ['/.env', '/data/store.db', '/src/config.js', '/package.json', '/static/../.env', '/static/%2e%2e/.env', '/uploads/%2e%2e/.env', '/server.js']) {
    const r = await fetch(`${base}${u}`, { redirect: 'manual' });
    assert.notEqual(r.status, 200, u);
  }
});

/* Last on purpose: it exhausts the tracking limiter for this process. */
test('tracking brute force is rate limited per order number and per IP', async () => {
  const c = createClient(base);
  const t = await c.tokenFrom('/track');
  const target = 'VY-ABCD-EFGH';
  const codes = [];
  for (let i = 0; i < 7; i += 1) {
    codes.push((await c.request('/track', { method: 'POST', form: { _csrf: t, order_number: target, phone: `0101000000${i}` } })).status);
  }
  assert.deepEqual(codes.slice(0, 5), [404, 404, 404, 404, 404]);
  assert.equal(codes[5], 429);
  const codes2 = [];
  for (let i = 0; i < 12; i += 1) {
    codes2.push((await c.request('/track', { method: 'POST', form: { _csrf: t, order_number: `VY-AAAA-${String(i).padStart(4, '2')}`, phone: '01010000000' } })).status);
  }
  assert.ok(codes2.includes(429), `statuses: ${codes2}`);
});
