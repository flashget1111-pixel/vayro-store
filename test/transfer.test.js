'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { loginAdmin, startServer, createClient, db, config } = require('./helpers');
const settings = require('../src/services/settings');

let base;
let server;
test.before(async () => {
  const started = await startServer();
  base = started.base;
  server = started.server;
});
test.after(() => server.close());

const product = async () => (await db.one("SELECT * FROM products WHERE slug = 'cairo-24'", []));
const variant = async () => (await db.one(`SELECT v.* FROM product_variants v JOIN colors c ON c.id = v.color_id
  JOIN sizes s ON s.id = v.size_id WHERE v.product_id = ? AND v.stock > 3 ORDER BY v.id LIMIT 1`, [(await product()).id]));

async function adminClient() {
  const client = createClient(base);
  await loginAdmin(client);
  client.token = await client.tokenFrom('/admin');
  return client;
}

async function addToCart(client, variantId, quantity = 1) {
  const token = await client.tokenFrom('/');
  await client.request('/cart/add', { method: 'POST', form: { _csrf: token, variant_id: variantId, quantity } });
  return token;
}

const TRANSFER_SETTINGS = {
  instapay_address: 'vayro@instapay', instapay_name: 'شركة ڤايرو',
  wallet_number: '01099998888', wallet_name: 'شركة ڤايرو', wallet_provider: 'فودافون كاش',
  transfer_note: 'اكتب رقم الطلب في المرجع',
};

/**
 * A real instapay order waiting for confirmation, built by the test that needs it.
 * Tests used to read an order left behind by an earlier test in the file, so running
 * one on its own failed on missing setup rather than on the behaviour under test.
 */
async function makeTransferOrder({ qty = 1, method = 'instapay' } = {}) {
  await settings.update(TRANSFER_SETTINGS, { adminId: 1, ip: '127.0.0.1' });
  const client = createClient(base);
  const v = await variant();
  const token = await addToCart(client, v.id, qty);
  const form = new FormData();
  form.set('_csrf', token);
  form.set('name', 'منى تحويل'); form.set('phone', '01033334444');
  form.set('governorate', 'الجيزة'); form.set('city', 'الدقي');
  form.set('street', 'شارع التحرير ١٠'); form.set('payment_method', method);
  form.set('sender_name', 'منى محمد'); form.set('sender_phone', '01033334444');
  const res = await client.request(`/checkout?_csrf=${token}`, { method: 'POST', body: form });
  const orderNumber = res.location ? res.location.split('?')[0].split('/').pop() : null;
  const order = orderNumber ? await db.one('SELECT * FROM orders WHERE order_number = ?', [orderNumber]) : null;
  return { order, orderNumber, client, variant: v, token };
}

test('a transfer method is unavailable until the store fills in its destination', async () => {
  const client = createClient(base);
  await addToCart(client, (await variant()).id);
  const token = await client.tokenFrom('/checkout');
  const page = await client.request('/checkout');
  // An unconfigured method is not offered at all: no disabled card, no transfer panel.
  assert.doesNotMatch(page.text, /تحويل إنستاباي/);
  assert.doesNotMatch(page.text, /تحويل من محفظة/);
  assert.doesNotMatch(page.text, /صورة التحويل/);

  const res = await client.request('/checkout', {
    method: 'POST',
    form: {
      _csrf: token, name: 'عميل تحويل', phone: '01011112222', governorate: 'القاهرة',
      city: 'المعادي', street: 'شارع ٩، عمارة ٤', payment_method: 'instapay',
      sender_name: 'عميل تحويل', sender_phone: '01011112222', payment_reference: 'TRX1',
    },
  });
  assert.equal(res.status, 400);
  assert.match(res.text, /مش متاحة/);
});

test('instapay checkout creates an awaiting_transfer order, holds stock and stores the proof', async () => {
  await settings.update({
    instapay_address: 'vayro@instapay', instapay_name: 'شركة ڤايرو',
    wallet_number: '01099998888', wallet_name: 'شركة ڤايرو', wallet_provider: 'فودافون كاش',
    transfer_note: 'اكتب رقم الطلب في المرجع',
  }, { adminId: 1, ip: '127.0.0.1' });

  const client = createClient(base);
  const v = (await variant());
  const before = v.stock;
  const token = await addToCart(client, v.id, 2);

  const form = new FormData();
  form.set('_csrf', token);
  form.set('name', 'منى تحويل');
  form.set('phone', '01033334444');
  form.set('governorate', 'الجيزة');
  form.set('city', 'الدقي');
  form.set('street', 'شارع التحرير ١٠');
  form.set('payment_method', 'instapay');
  form.set('sender_name', 'منى محمد');
  form.set('sender_phone', '01033334444');
  form.set('payment_reference', 'INSTA-778');
  form.set('proof', new Blob([Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452','hex'), Buffer.from('test-bytes')])], { type: 'image/png' }), 'proof.png');

  const res = await client.request(`/checkout?_csrf=${token}`, { method: 'POST', body: form });
  assert.equal(res.status, 302);
  const orderNumber = res.location.split('?')[0].split('/').pop();
  const order = (await db.one('SELECT * FROM orders WHERE order_number = ?', [orderNumber]));
  assert.ok(order);
  assert.equal(order.status, 'awaiting_transfer');
  assert.equal(order.payment_method, 'instapay');
  assert.equal(order.payment_status, 'unpaid');
  assert.equal(order.sender_name, 'منى محمد');
  assert.equal(order.payment_reference, 'INSTA-778');
  assert.match(order.transfer_proof, /^\d+-[a-f0-9]{16}\.png$/);
  assert.ok(fs.existsSync(`${config.privateProofsDir}/${order.transfer_proof}`));
  assert.equal((await client.request(`/uploads/${order.transfer_proof}`)).status, 404);
  assert.notEqual((await client.request(`/admin/orders/${order.id}/proof`)).status, 200);
  const admin = await adminClient();
  const receipt = await admin.request(`/admin/orders/${order.id}/proof`);
  assert.equal(receipt.status, 200);
  assert.equal(receipt.headers.get('cache-control'), 'private, no-store');
  assert.equal(receipt.headers.get('content-type'), 'image/png');

  const after = (await db.one('SELECT stock FROM product_variants WHERE id = ?', [v.id])).stock;
  assert.equal(after, before - 2, 'stock is held exactly like COD');

  const page = await client.request(`/order/${orderNumber}`);
  assert.match(page.text, /الطلب محجوز بس مش مؤكد لسه/);
  assert.match(page.text, /vayro@instapay/);
  await settings.update({ instapay_address: 'new-demo@instapay' }, { adminId: 1, ip: '127.0.0.1' });
  const reloaded = await client.request(`/order/${orderNumber}`);
  assert.match(reloaded.text, /vayro@instapay/);
  assert.doesNotMatch(reloaded.text, /new-demo@instapay/);
  assert.match(page.text, /مش هيتشحن قبل تأكيد التحويل/);
});

test('only the admin can confirm the transfer, and confirmation is audited', async () => {
  const { order } = await makeTransferOrder();
  assert.ok(order, 'the transfer order was created');
  const customer = createClient(base);
  const blocked = await customer.request(`/admin/orders/${order.id}/status`, {
    method: 'POST', form: { status: 'confirmed' },
  });
  assert.equal(blocked.status, 403, 'a customer cannot confirm a transfer');

  const admin = await adminClient();
  const res = await admin.request(`/admin/orders/${order.id}/status`, {
    method: 'POST', form: { _csrf: admin.token, status: 'confirmed', note: 'التحويل وصل' },
  });
  assert.equal(res.status, 302);

  const after = (await db.one('SELECT * FROM orders WHERE id = ?', [order.id]));
  assert.equal(after.status, 'confirmed');
  assert.equal(after.payment_status, 'paid');
  assert.ok(after.payment_confirmed_at);
  assert.equal(after.payment_confirmed_by, 1);

  const entry = (await db.one("SELECT * FROM audit_log WHERE action = 'order.status' AND entity_id = ? ORDER BY id DESC", [String(order.id)]));
  assert.ok(entry, 'status change is in the audit log');
  assert.equal(entry.actor_type, 'admin');
  assert.equal(entry.actor_id, 1);
  assert.match(entry.meta, /confirmed/);
});

test('rejecting a transfer returns the held stock', async () => {
  await settings.update(TRANSFER_SETTINGS, { adminId: 1, ip: '127.0.0.1' });
  // a fresh transfer order to reject
  const client = createClient(base);
  const v = (await db.one('SELECT * FROM product_variants WHERE product_id = ? AND stock > 2 ORDER BY id LIMIT 1', [(await product()).id]));
  const token = await addToCart(client, v.id, 2);
  const before = (await db.one('SELECT stock FROM product_variants WHERE id = ?', [v.id])).stock;

  const form = new FormData();
  form.set('_csrf', token);
  form.set('name', 'كريم تحويل'); form.set('phone', '01055556666');
  form.set('governorate', 'الإسكندرية'); form.set('city', 'سموحة');
  form.set('street', 'شارع فوزي معاذ ٧'); form.set('payment_method', 'wallet');
  form.set('sender_name', 'كريم سيد'); form.set('sender_phone', '01055556666');
  const created = await client.request(`/checkout?_csrf=${token}`, { method: 'POST', body: form });
  assert.equal(created.status, 302);
  const number = created.location.split('?')[0].split('/').pop();
  const transferOrder = (await db.one('SELECT * FROM orders WHERE order_number = ?', [number]));
  assert.equal(transferOrder.status, 'awaiting_transfer');
  assert.equal((await db.one('SELECT stock FROM product_variants WHERE id = ?', [v.id])).stock, before - 2);

  const admin = await adminClient();
  const res = await admin.request(`/admin/orders/${transferOrder.id}/status`, {
    method: 'POST', form: { _csrf: admin.token, status: 'rejected', note: 'التحويل مش وصل' },
  });
  assert.equal(res.status, 302);

  const after = (await db.one('SELECT * FROM orders WHERE id = ?', [transferOrder.id]));
  assert.equal(after.status, 'rejected');
  assert.equal(after.payment_status, 'unpaid');
  assert.equal((await db.one('SELECT stock FROM product_variants WHERE id = ?', [v.id])).stock, before,
    'stock comes back, it is not left held');
  const movement = (await db.one("SELECT * FROM inventory_movements WHERE order_id = ? AND reason = 'cancel'", [transferOrder.id]));
  assert.equal(movement.delta, 2);
});

test('saving destination settings is audited and unlocks the method', async () => {
  const admin = await adminClient();
  const res = await admin.request('/admin/settings', {
    method: 'POST',
    form: {
      _csrf: admin.token, instapay_address: 'pay@vayro.co', instapay_name: 'ڤايرو',
      wallet_provider: 'فودافون كاش', wallet_number: '01012340000', wallet_name: 'ڤايرو',
      transfer_note: 'اكتب رقم الطلب',
    },
  });
  assert.equal(res.status, 302);
  assert.deepEqual(settings.availability(await settings.get()), { cod: true, instapay: true, wallet: true });
  assert.ok((await db.one("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'settings.update'", [])).c > 0);
  const page = await admin.request('/admin/settings');
  assert.match(page.text, /متاح للعملاء/);
});
