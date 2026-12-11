'use strict';
/**
 * Seeds the SAMPLE catalogue, coupons, shipping zones and a few demo orders.
 * Every seeded row is fake: products are placeholders, customers are named
 * "عميل تجريبي" and demo orders carry an internal note saying so.
 */
const bcrypt = require('bcryptjs');
const config = require('../config');
const { db } = require('./index');
const { migrate } = require('./migrate');
const data = require('./sample-data');

function seedAdmin() {
  const { email, password, name } = config.adminSeed;
  const existing = db.prepare('SELECT COUNT(*) AS c FROM admins').get().c;
  if (existing > 0) return;
  if (!email || !password) {
    console.warn('[seed] ADMIN_EMAIL / ADMIN_PASSWORD not set - no admin account created.');
    return;
  }
  const weak = ['password1234', 'changeme1234', 'administrator', '123456789012', 'qwertyuiop12'];
  if (password.length < 12 || weak.includes(password.toLowerCase()) || new Set(password).size < 5) {
    console.warn('[seed] ADMIN_PASSWORD must be at least 12 characters and not a common word - refusing to create the admin.');
    return;
  }
  db.prepare('INSERT INTO admins (email, password_hash, name, role) VALUES (?, ?, ?, ?)')
    .run(email.toLowerCase(), bcrypt.hashSync(password, 12), name, 'admin');
  console.log(`[seed] admin created: ${email}`);
}

function seedCatalog() {
  const now = new Date().toISOString();
  const insertCategory = db.prepare(
    'INSERT INTO categories (name, slug, description, sort_order) VALUES (?, ?, ?, ?)');
  const insertColor = db.prepare('INSERT INTO colors (slug, name, hex) VALUES (?, ?, ?)');
  const insertSize = db.prepare('INSERT INTO sizes (code, label, sort_order) VALUES (?, ?, ?)');
  const insertProduct = db.prepare(`INSERT INTO products
    (sku, slug, name, description, category_id, base_price, sale_price, status, is_featured, material, created_at, updated_at)
    VALUES (@sku, @slug, @name, @description, @category_id, @base_price, @sale_price, 'active', @is_featured, @material, @created_at, @updated_at)`);
  const insertImage = db.prepare(
    'INSERT INTO product_images (product_id, path, alt, position) VALUES (?, ?, ?, ?)');
  const insertVariant = db.prepare(`INSERT INTO product_variants
    (product_id, color_id, size_id, sku, stock, low_stock_threshold)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const insertMovement = db.prepare(`INSERT INTO inventory_movements
    (variant_id, delta, reason, note, stock_after) VALUES (?, ?, 'seed', ?, ?)`);

  const catIds = {};
  for (const c of data.categories) {
    catIds[c.slug] = insertCategory.run(c.name, c.slug, c.description, c.sort).lastInsertRowid;
  }
  const colorIds = {};
  for (const c of data.colors) colorIds[c.slug] = insertColor.run(c.slug, c.name, c.hex).lastInsertRowid;
  const sizeIds = {};
  for (const s of data.sizes) sizeIds[s.code] = insertSize.run(s.code, s.label, s.sort).lastInsertRowid;

  const created = [];
  data.products.forEach((p, index) => {
    const created_at = new Date(Date.now() - (data.products.length - index) * 36e5 * 20).toISOString();
    const productId = insertProduct.run({
      sku: p.sku, slug: p.slug, name: p.name, description: p.description,
      category_id: catIds[p.category], base_price: p.price, sale_price: p.sale,
      is_featured: p.featured ? 1 : 0, material: p.material,
      created_at, updated_at: created_at,
    }).lastInsertRowid;

    p.colors.forEach((colorSlug, i) => {
      insertImage.run(productId, `/static/img/products/${p.slug}-${colorSlug}.svg`,
        `${p.name} - لون ${data.colors.find((c) => c.slug === colorSlug).name}`, i);
    });
    insertImage.run(productId, `/static/img/products/${p.slug}-detail.svg`, `${p.name} - تفاصيل القماش`, p.colors.length);

    for (const colorSlug of p.colors) {
      const stockForColor = p.stock[colorSlug] || {};
      for (const s of data.sizes) {
        const stock = stockForColor[s.code] ?? 0;
        const variantId = insertVariant.run(
          productId, colorIds[colorSlug], sizeIds[s.code],
          `${p.sku}-${colorSlug.toUpperCase()}-${s.code}`, stock, config.commerce.lowStockThreshold,
        ).lastInsertRowid;
        if (stock > 0) insertMovement.run(variantId, stock, 'بضاعة أول المدة (بيانات تجريبية)', stock);
      }
    }
    created.push({ ...p, id: productId });
  });
  return created;
}

function seedShipping() {
  const insert = db.prepare(
    'INSERT INTO shipping_zones (governorate, cost, free_over, eta_min_days, eta_max_days) VALUES (?, ?, ?, ?, ?)');
  for (const [gov, cost, min, max] of data.shippingZones) {
    insert.run(gov, cost, config.commerce.freeShippingOver, min, max);
  }
}

function seedCoupons() {
  const insert = db.prepare(`INSERT INTO coupons
    (code, type, value, min_subtotal, max_uses, is_active, ends_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const c of data.coupons) {
    insert.run(c.code, c.type, c.value, c.min_subtotal, c.max_uses, c.is_active, c.ends_at || null);
  }
}

function seedDemoOrders(products) {
  const insertCustomer = db.prepare('INSERT INTO customers (name, phone, email) VALUES (?, ?, ?)');
  const insertAddress = db.prepare(`INSERT INTO addresses
    (customer_id, label, governorate, city, street, building, is_default) VALUES (?, 'البيت', ?, ?, ?, ?, 1)`);
  const insertOrder = db.prepare(`INSERT INTO orders
    (order_number, customer_id, status, payment_method, payment_status, subtotal, discount_total,
     shipping_total, grand_total, customer_name, phone, governorate, city, street, building,
     notes, internal_note, placed_at, updated_at, status_changed_at)
    VALUES (@order_number, @customer_id, @status, 'cod', @payment_status, @subtotal, 0,
     @shipping_total, @grand_total, @customer_name, @phone, @governorate, @city, @street, @building,
     @notes, @internal_note, @placed_at, @placed_at, @placed_at)`);
  const insertItem = db.prepare(`INSERT INTO order_items
    (order_id, product_id, variant_id, product_name, variant_label, sku, unit_price, quantity, line_total)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const findVariant = db.prepare(`SELECT v.id, v.sku, v.stock, c.name AS color, s.code AS size
    FROM product_variants v JOIN colors c ON c.id = v.color_id JOIN sizes s ON s.id = v.size_id
    WHERE v.product_id = ? AND c.slug = ? AND s.code = ?`);
  const decStock = db.prepare('UPDATE product_variants SET stock = stock - ? WHERE id = ?');
  const movement = db.prepare(`INSERT INTO inventory_movements
    (variant_id, order_id, delta, reason, note, stock_after) VALUES (?, ?, ?, 'order', ?, ?)`);

  const plans = [
    { customer: 0, status: 'delivered', payment_status: 'paid', daysAgo: 9,
      items: [{ p: 'oversize-satar', color: 'black', size: 'L', qty: 2 }, { p: 'classic-cotton', color: 'white', size: 'M', qty: 1 }] },
    { customer: 1, status: 'processing', payment_status: 'unpaid', daysAgo: 2,
      items: [{ p: 'cairo-24', color: 'black', size: 'M', qty: 1 }, { p: 'boxy-nagma', color: 'navy', size: 'L', qty: 1 }] },
    { customer: 2, status: 'pending', payment_status: 'unpaid', daysAgo: 0,
      items: [{ p: 'khat-arabi', color: 'offwhite', size: 'XL', qty: 1 }] },
  ];

  const zoneCost = (gov) => db.prepare('SELECT cost FROM shipping_zones WHERE governorate = ?').get(gov)?.cost ?? 6000;
  let seq = 0;
  for (const plan of plans) {
    const cust = data.sampleCustomers[plan.customer];
    let customer = db.prepare('SELECT * FROM customers WHERE phone = ?').get(cust.phone);
    if (!customer) {
      const id = insertCustomer.run(cust.name, cust.phone, cust.email).lastInsertRowid;
      insertAddress.run(id, cust.governorate, cust.city, cust.street, cust.building);
      customer = { id };
    }
    const placed_at = new Date(Date.now() - plan.daysAgo * 864e5 - 3600e3).toISOString();
    let subtotal = 0;
    const rows = [];
    for (const item of plan.items) {
      const product = products.find((p) => p.slug === item.p);
      const variant = findVariant.get(product.id, item.color, item.size);
      const unit = product.sale || product.price;
      const line = unit * item.qty;
      subtotal += line;
      rows.push({ product, variant, unit, qty: item.qty, line });
    }
    const shipping = zoneCost(cust.governorate);
    seq += 1;
    const orderId = insertOrder.run({
      order_number: `VY-DEMO-${String(seq).padStart(3, '0')}`,
      customer_id: customer.id, status: plan.status, payment_status: plan.payment_status,
      subtotal, shipping_total: shipping, grand_total: subtotal + shipping,
      customer_name: cust.name, phone: cust.phone, governorate: cust.governorate,
      city: cust.city, street: cust.street, building: cust.building,
      notes: null, internal_note: 'طلب تجريبي (Sample data) - مش طلب حقيقي.',
      placed_at,
    }).lastInsertRowid;
    for (const r of rows) {
      insertItem.run(orderId, r.product.id, r.variant.id, r.product.name,
        `${r.variant.color} / ${r.variant.size}`, r.variant.sku, r.unit, r.qty, r.line);
      if (plan.status !== 'cancelled' && plan.status !== 'rejected') {
        decStock.run(r.qty, r.variant.id);
        const after = db.prepare('SELECT stock FROM product_variants WHERE id = ?').get(r.variant.id).stock;
        movement.run(r.variant.id, orderId, -r.qty, 'طلب تجريبي', after);
      }
    }
  }
}

function seed() {
  migrate();
  const already = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  if (already > 0) {
    console.log('[seed] products already exist - nothing seeded. Use `npm run reset` to start over.');
    seedAdmin();
    return;
  }
  const run = db.transaction(() => {
    const products = seedCatalog();
    seedShipping();
    seedCoupons();
    seedDemoOrders(products);
  });
  run.immediate();
  seedAdmin();
  console.log('[seed] sample catalogue, coupons, shipping zones and 3 demo orders inserted.');
}

if (require.main === module) seed();
module.exports = { seed };
