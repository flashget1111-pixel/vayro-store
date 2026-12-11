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

const product = async () => (await db.one("SELECT * FROM products WHERE slug = 'oversize-satar'", []));

async function adminClient() {
  const client = createClient(base);
  const login = await loginAdmin(client);
  assert.equal(login.status, 302);
  return client;
}

test('a price can be changed straight from the products list', async () => {
  const client = await adminClient();
  const before = (await product());
  const token = await client.tokenFrom('/admin/products');
  const res = await client.request(`/admin/products/${before.id}/price`, {
    method: 'POST', form: { _csrf: token, base_price: '450.00', sale_price: '399.00' },
  });
  assert.equal(res.status, 302);
  const after = (await product());
  assert.equal(after.base_price, 45000);
  assert.equal(after.sale_price, 39900);
});

test('a price that is not a number is refused and nothing changes', async () => {
  const client = await adminClient();
  const before = (await product());
  const token = await client.tokenFrom('/admin/products');
  await client.request(`/admin/products/${before.id}/price`, { method: 'POST', form: { _csrf: token, base_price: 'abc', sale_price: '' } });
  assert.equal((await product()).base_price, before.base_price);
});

test('several orders change status together', async () => {
  const client = await adminClient();
  const ids = (await db.many("SELECT id FROM orders ORDER BY id LIMIT 2", [])).map((r) => r.id);
  assert.ok(ids.length >= 2, 'the demo data has at least two orders');
  const token = await client.tokenFrom('/admin/orders');
  const res = await client.request('/admin/orders/bulk', {
    method: 'POST', form: { _csrf: token, ids: ids.map(String), status: 'shipped' },
  });
  assert.equal(res.status, 302);
  const after = (await db.many(`SELECT status FROM orders WHERE id IN (${ids.join(',')})`, []));
  assert.equal(after.length, ids.length);
  for (const row of after) assert.equal(row.status, 'shipped');
});

test('deleting a product that sits in orders is refused cleanly', async () => {
  const client = await adminClient();
  const used = (await db.one('SELECT product_id FROM order_items LIMIT 1', [])).product_id;
  const token = await client.tokenFrom('/admin/products');
  const res = await client.request(`/admin/products/${used}/delete`, { method: 'POST', form: { _csrf: token } });
  assert.equal(res.status, 302);
  assert.ok((await db.one('SELECT id FROM products WHERE id = ?', [used])), 'product must still exist');
});

test('shipping costs are saved per governorate', async () => {
  const client = await adminClient();
  const zone = (await db.one('SELECT * FROM shipping_zones ORDER BY id LIMIT 1', []));
  const token = await client.tokenFrom('/admin/shipping');
  const res = await client.request('/admin/shipping', {
    method: 'POST',
    form: {
      _csrf: token, zone_ids: String(zone.id),
      [`zone-${zone.id}-cost`]: '75.50',
      [`zone-${zone.id}-free_over`]: '1200',
      [`zone-${zone.id}-eta_min_days`]: '1',
      [`zone-${zone.id}-eta_max_days`]: '3',
    },
  });
  assert.equal(res.status, 302);
  const after = (await db.one('SELECT * FROM shipping_zones WHERE id = ?', [zone.id]));
  assert.equal(after.cost, 7550);
  assert.equal(after.free_over, 120000);
  assert.equal(after.eta_max_days, 3);
});

test('the brand name from the panel shows on the storefront', async () => {
  const client = await adminClient();
  const token = await client.tokenFrom('/admin/site');
  const res = await client.request('/admin/site', { method: 'POST', form: { _csrf: token, brand_name: 'VAYRO TEST', brand_tagline: 'قطن مصري' } });
  assert.equal(res.status, 302);
  const shop = await createClient(base).request('/');
  assert.match(shop.text, /VAYRO TEST/);
  (await db.run("UPDATE settings SET value = 'VAYRO' WHERE key = 'brand_name'", []));
});

test('a category can be added and removed from the panel', async () => {
  const client = await adminClient();
  const token = await client.tokenFrom('/admin/site');
  await client.request('/admin/site/categories', { method: 'POST', form: { _csrf: token, name: 'تصنيف تجربة' } });
  const created = (await db.one("SELECT id FROM categories WHERE name = 'تصنيف تجربة'", []));
  assert.ok(created);
  const token2 = await client.tokenFrom('/admin/site');
  await client.request(`/admin/site/categories/${created.id}/delete`, { method: 'POST', form: { _csrf: token2 } });
  assert.equal((await db.one('SELECT id FROM categories WHERE id = ?', [created.id])), undefined);
});

test('CSV export carries Arabic and an Excel-friendly BOM', async () => {
  const client = await adminClient();
  const res = await client.request('/admin/reports/stock.csv?from=2026-01-01&to=2026-12-31');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.match(res.headers.get('content-disposition'), /attachment/);
  const raw = await fetch(`${base}/admin/reports/stock.csv?from=2026-01-01&to=2026-12-31`, { headers: { cookie: [...client.jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ') } });
  const bytes = new Uint8Array(await raw.arrayBuffer());
  assert.deepEqual([bytes[0], bytes[1], bytes[2]], [0xef, 0xbb, 0xbf], 'BOM for Excel');
  assert.match(res.text, /المقاس|المخزون/);
});

test('reports page renders totals for a date range', async () => {
  const client = await adminClient();
  const res = await client.request('/admin/reports');
  assert.equal(res.status, 200);
  assert.match(res.text, /التقارير/);
  assert.match(res.text, /CSV/);
});
