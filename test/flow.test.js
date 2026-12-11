'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loginAdmin, startServer, createClient, db } = require('./helpers');

let base;
let server;

test.before(async () => {
  const started = await startServer();
  base = started.base;
  server = started.server;
});

test.after(() => server.close());

const product = () => db.prepare("SELECT * FROM products WHERE slug = 'oversize-satar'").get();
const variants = () => db.prepare(`SELECT v.*, c.slug AS color, s.code AS size FROM product_variants v
  JOIN colors c ON c.id = v.color_id JOIN sizes s ON s.id = v.size_id
  WHERE v.product_id = ? ORDER BY v.id`).all(product().id);

test('storefront renders products and product page', async () => {
  const client = createClient(base);
  const home = await client.request('/');
  assert.equal(home.status, 200);
  assert.match(home.text, /VAYRO/);
  assert.match(home.text, /oversize-satar/);

  const page = await client.request('/product/oversize-satar');
  assert.equal(page.status, 200);
  assert.match(page.text, /data-variant-id/);
  const variant = variants().find((v) => v.stock > 0);
  assert.ok(page.text.includes(`data-variant-id="${variant.id}"`));
});

test('search and filters narrow the catalogue', async () => {
  const client = createClient(base);
  const all = await client.request('/shop');
  const filtered = await client.request('/shop?size=XXL&color=navy');
  assert.equal(filtered.status, 200);
  const allCount = Number(all.text.match(/(\d+) منتج/)[1]);
  const filteredCount = Number(filtered.text.match(/(\d+) منتج/)[1]);
  assert.ok(filteredCount <= allCount, 'filtered result must not exceed the full catalogue');
  const search = await client.request('/shop?q=' + encodeURIComponent('موجة'));
  assert.match(search.text, /oversize-mawga/);
});

test('add to cart, update quantity and remove', async () => {
  const client = createClient(base);
  const token = await client.tokenFrom('/product/oversize-satar');
  const variant = variants().find((v) => v.stock > 3);

  const add = await client.request('/cart/add', {
    method: 'POST',
    form: { _csrf: token, variant_id: variant.id, quantity: 2 },
  });
  assert.equal(add.status, 302);

  let cart = await client.request('/cart');
  assert.match(cart.text, /سلة/);
  assert.match(cart.text, new RegExp(`value="${variant.id}"`));

  const update = await client.request('/cart/update', {
    method: 'POST', form: { _csrf: token, variant_id: variant.id, quantity: 1 },
  });
  assert.equal(update.status, 302);

  const remove = await client.request('/cart/remove', {
    method: 'POST', form: { _csrf: token, variant_id: variant.id },
  });
  assert.equal(remove.status, 302);
  cart = await client.request('/cart');
  assert.match(cart.text, /السلة فاضية/);
});

test('add to cart refuses more than the available stock', async () => {
  const client = createClient(base);
  const token = await client.tokenFrom('/product/oversize-satar');
  const variant = variants().find((v) => v.stock === 1) || variants()[0];
  const res = await client.request('/cart/add', {
    method: 'POST',
    form: { _csrf: token, variant_id: variant.id, quantity: variant.stock + 5 },
    headers: { accept: 'application/json' },
  });
  assert.equal(res.status, 409);
});

test('writes without a CSRF token are rejected', async () => {
  const client = createClient(base);
  const res = await client.request('/cart/add', {
    method: 'POST', form: { variant_id: variants()[0].id, quantity: 1 },
  });
  assert.equal(res.status, 403);
});

test('coupon applies and an expired coupon is refused', async () => {
  const client = createClient(base);
  const token = await client.tokenFrom('/product/oversize-satar');
  const variant = variants().find((v) => v.stock > 3);
  await client.request('/cart/add', { method: 'POST', form: { _csrf: token, variant_id: variant.id, quantity: 2 } });

  const ok = await client.request('/cart/coupon', { method: 'POST', form: { _csrf: token, code: 'VAYRO10' } });
  assert.equal(ok.status, 302);
  const cart = await client.request('/cart');
  assert.match(cart.text, /VAYRO10/);

  const bad = await client.request('/cart/coupon', { method: 'POST', form: { _csrf: token, code: 'EXPIRED10' } });
  assert.equal(bad.status, 302);
  const after = await client.request('/cart');
  assert.match(after.text, /انتهت صلاحيته/);
});

async function placeOrder(client, token, variantId, quantity, extra = {}) {
  await client.request('/cart/add', { method: 'POST', form: { _csrf: token, variant_id: variantId, quantity } });
  return client.request('/checkout', {
    method: 'POST',
    form: {
      _csrf: token, name: 'أحمد تجريبي', phone: '01012345678', governorate: 'القاهرة',
      city: 'مدينة نصر', street: 'شارع عباس العقاد ١٢', building: '٣', notes: '',
      payment_method: 'cod', coupon_code: '', ...extra,
    },
  });
}

test('checkout creates a real order and decrements stock', async () => {
  const client = createClient(base);
  const token = await client.tokenFrom('/product/oversize-satar');
  const variant = variants().find((v) => v.stock > 2);
  const before = db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(variant.id).stock;

  const res = await placeOrder(client, token, variant.id, 2);
  assert.equal(res.status, 302);
  const location = res.location;
  assert.match(location, /^\/order\/VY-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}\?placed=1$/);

  const orderNumber = location.split('?')[0].split('/').pop();
  const order = db.prepare('SELECT * FROM orders WHERE order_number = ?').get(orderNumber);
  assert.ok(order, 'order row exists');
  assert.equal(order.status, 'pending');
  assert.equal(order.payment_method, 'cod');
  assert.equal(order.subtotal, (product().sale_price || product().base_price) * 2);
  assert.equal(order.shipping_total, 4500);
  assert.equal(order.grand_total, order.subtotal + 4500);

  const after = db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(variant.id).stock;
  assert.equal(after, before - 2);

  const movement = db.prepare("SELECT * FROM inventory_movements WHERE order_id = ? AND reason = 'order'").get(order.id);
  assert.equal(movement.delta, -2);
  assert.equal(movement.stock_after, after);

  const confirmation = await client.request(location);
  assert.equal(confirmation.status, 200);
  assert.match(confirmation.text, new RegExp(orderNumber));

  const cart = await client.request('/cart');
  assert.match(cart.text, /السلة فاضية/);
});

test('checkout validates the phone number and governorate', async () => {
  const client = createClient(base);
  const token = await client.tokenFrom('/product/oversize-satar');
  const variant = variants().find((v) => v.stock > 1);
  await client.request('/cart/add', { method: 'POST', form: { _csrf: token, variant_id: variant.id, quantity: 1 } });
  const res = await client.request('/checkout', {
    method: 'POST',
    form: {
      _csrf: token, name: 'أحمد', phone: '123', governorate: 'القاهرة',
      city: 'نصر', street: 'شارع', payment_method: 'cod',
    },
  });
  assert.equal(res.status, 400);
  assert.match(res.text, /رقم الموبايل لازم/);
});

test('the last piece cannot be sold twice', async () => {
  const variant = variants().find((v) => v.stock >= 2);
  db.prepare('UPDATE product_variants SET stock = 1 WHERE id = ?').run(variant.id);

  const clientA = createClient(base);
  const clientB = createClient(base);
  const [tokenA, tokenB] = await Promise.all([clientA.tokenFrom('/'), clientB.tokenFrom('/')]);
  await clientA.request('/cart/add', { method: 'POST', form: { _csrf: tokenA, variant_id: variant.id, quantity: 1 } });
  await clientB.request('/cart/add', { method: 'POST', form: { _csrf: tokenB, variant_id: variant.id, quantity: 1 } });

  const form = {
    name: 'مشتري تجريبي', phone: '01098765432', governorate: 'الجيزة',
    city: 'الدقي', street: 'شارع التحرير ٥', payment_method: 'cod', coupon_code: '',
  };
  const [resA, resB] = await Promise.all([
    clientA.request('/checkout', { method: 'POST', form: { _csrf: tokenA, ...form } }),
    clientB.request('/checkout', { method: 'POST', form: { _csrf: tokenB, ...form } }),
  ]);
  const statuses = [resA.status, resB.status].sort();
  assert.deepEqual(statuses, [302, 409], 'exactly one checkout wins, the other is refused');
  const stock = db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(variant.id).stock;
  assert.equal(stock, 0);
});

test('admin pages require a session and reject a bad password', async () => {
  const client = createClient(base);
  const dashboard = await client.request('/admin');
  assert.equal(dashboard.status, 302);
  assert.match(dashboard.location, /\/admin\/login/);

  const token = await client.tokenFrom('/admin/login');
  const bad = await client.request('/admin/login', {
    method: 'POST', form: { _csrf: token, email: 'admin@test.local', password: 'wrong-password' },
  });
  assert.equal(bad.status, 401);

  const good = await loginAdmin(client);
  assert.equal(good.status, 302);
  assert.equal(good.location, '/admin');

  const authed = await client.request('/admin');
  assert.equal(authed.status, 200);
  assert.match(authed.text, /لوحة التحكم/);
  assert.match(authed.text, /إجمالي المبيعات/);
});

test('login is rate limited', async () => {
  const client = createClient(base);
  const token = await client.tokenFrom('/admin/login');
  let last;
  for (let i = 0; i < 10; i += 1) {
    last = await client.request('/admin/login', {
      method: 'POST', form: { _csrf: token, email: 'ratelimit@test.local', password: 'nope-nope-nope' },
    });
  }
  assert.equal(last.status, 429);
});

test('admin can change status, restock on cancel, and add a note', async () => {
  const admin = createClient(base);
  await loginAdmin(admin);
  const token = await admin.tokenFrom('/admin');

  const order = db.prepare("SELECT * FROM orders WHERE status = 'pending' ORDER BY id DESC LIMIT 1").get();
  const item = db.prepare('SELECT * FROM order_items WHERE order_id = ?').get(order.id);
  const stockBefore = db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(item.variant_id).stock;

  const cancel = await admin.request(`/admin/orders/${order.id}/status`, {
    method: 'POST', form: { _csrf: token, status: 'cancelled', note: 'العميل طلب الإلغاء' },
  });
  assert.equal(cancel.status, 302);

  const after = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  assert.equal(after.status, 'cancelled');
  const stockAfter = db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(item.variant_id).stock;
  assert.equal(stockAfter, stockBefore + item.quantity);
  const restock = db.prepare("SELECT * FROM inventory_movements WHERE order_id = ? AND reason = 'cancel'").get(order.id);
  assert.equal(restock.delta, item.quantity);

  const note = await admin.request(`/admin/orders/${order.id}/notes`, {
    method: 'POST', form: { _csrf: token, body: 'اتصلنا بالعميل وتم الاسترجاع' },
  });
  assert.equal(note.status, 302);
  const detail = await admin.request(`/admin/orders/${order.id}`);
  assert.match(detail.text, /اتصلنا بالعميل/);
  assert.match(detail.text, /ملغي/);
});

test('admin stock edit writes an inventory movement and the audit log', async () => {
  const admin = createClient(base);
  await loginAdmin(admin);
  const token = await admin.tokenFrom('/admin');
  const variant = variants()[0];
  const res = await admin.request(`/admin/inventory/${variant.id}`, {
    method: 'POST', form: { _csrf: token, stock: 42, note: 'جرد' },
  });
  assert.equal(res.status, 302);
  assert.equal(db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(variant.id).stock, 42);
  const movement = db.prepare("SELECT * FROM inventory_movements WHERE variant_id = ? AND reason = 'manual' ORDER BY id DESC").get(variant.id);
  assert.equal(movement.stock_after, 42);
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'inventory.set'").get().c > 0);
});
