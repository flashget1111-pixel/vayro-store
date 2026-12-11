'use strict';
/**
 * Seeds the SAMPLE catalogue, coupons, shipping zones and a few demo orders.
 * Every seeded row is fake: products are placeholders, customers are named
 * "عميل تجريبي" and demo orders carry an internal note saying so.
 */
const bcrypt = require('bcryptjs');
const config = require('../config');
const { all, get, run, tx } = require('./index');
const { migrate } = require('./migrate');
const data = require('./sample-data');

async function seedAdmin() {
  const { email, password, name } = config.adminSeed;
  const existing = Number((await get('SELECT COUNT(*) AS c FROM admins')).c);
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
  await run('INSERT INTO admins (email, password_hash, name, role) VALUES (?, ?, ?, ?)',
    [email.toLowerCase(), bcrypt.hashSync(password, 12), name, 'admin']);
  console.log(`[seed] admin created: ${email}`);
}

async function seedCatalog() {
  const catIds = {};
  for (const c of data.categories) {
    const r = await run('INSERT INTO categories (name, slug, description, sort_order) VALUES (?, ?, ?, ?)',
      [c.name, c.slug, c.description, c.sort]);
    catIds[c.slug] = r.lastInsertRowid;
  }
  const colorIds = {};
  for (const c of data.colors) {
    const r = await run('INSERT INTO colors (slug, name, hex) VALUES (?, ?, ?)', [c.slug, c.name, c.hex]);
    colorIds[c.slug] = r.lastInsertRowid;
  }
  const sizeIds = {};
  for (const s of data.sizes) {
    const r = await run('INSERT INTO sizes (code, label, sort_order) VALUES (?, ?, ?)', [s.code, s.label, s.sort]);
    sizeIds[s.code] = r.lastInsertRowid;
  }

  const created = [];
  for (const [index, p] of data.products.entries()) {
    const created_at = new Date(Date.now() - (data.products.length - index) * 36e5 * 20).toISOString();
    const inserted = await run(`INSERT INTO products
      (sku, slug, name, description, category_id, base_price, sale_price, status, is_featured, material, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
    [p.sku, p.slug, p.name, p.description, catIds[p.category], p.price, p.sale,
      p.featured ? 1 : 0, p.material, created_at, created_at]);
    const productId = inserted.lastInsertRowid;

    for (const [i, colorSlug] of p.colors.entries()) {
      await run('INSERT INTO product_images (product_id, path, alt, position) VALUES (?, ?, ?, ?)',
        [productId, `/static/img/products/${p.slug}-${colorSlug}.svg`,
          `${p.name} - لون ${data.colors.find((c) => c.slug === colorSlug).name}`, i]);
    }
    await run('INSERT INTO product_images (product_id, path, alt, position) VALUES (?, ?, ?, ?)',
      [productId, `/static/img/products/${p.slug}-detail.svg`, `${p.name} - تفاصيل القماش`, p.colors.length]);

    for (const colorSlug of p.colors) {
      const stockForColor = p.stock[colorSlug] || {};
      for (const s of data.sizes) {
        const stock = stockForColor[s.code] ?? 0;
        const variant = await run(`INSERT INTO product_variants
          (product_id, color_id, size_id, sku, stock, low_stock_threshold)
          VALUES (?, ?, ?, ?, ?, ?)`,
        [productId, colorIds[colorSlug], sizeIds[s.code],
          `${p.sku}-${colorSlug.toUpperCase()}-${s.code}`, stock, config.commerce.lowStockThreshold]);
        if (stock > 0) {
          await run(`INSERT INTO inventory_movements
            (variant_id, delta, reason, note, stock_after) VALUES (?, ?, 'seed', ?, ?)`,
          [variant.lastInsertRowid, stock, 'بضاعة أول المدة (بيانات تجريبية)', stock]);
        }
      }
    }
    created.push({ ...p, id: productId });
  }
  return created;
}

async function seedShipping() {
  for (const [gov, cost, min, max] of data.shippingZones) {
    await run('INSERT INTO shipping_zones (governorate, cost, free_over, eta_min_days, eta_max_days) VALUES (?, ?, ?, ?, ?)',
      [gov, cost, config.commerce.freeShippingOver, min, max]);
  }
}

async function seedCoupons() {
  for (const c of data.coupons) {
    await run(`INSERT INTO coupons
      (code, type, value, min_subtotal, max_uses, is_active, ends_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [c.code, c.type, c.value, c.min_subtotal, c.max_uses, c.is_active, c.ends_at || null]);
  }
}

async function seedDemoOrders(products) {
  const plans = [
    { customer: 0, status: 'delivered', payment_status: 'paid', daysAgo: 9,
      items: [{ p: 'oversize-satar', color: 'black', size: 'L', qty: 2 }, { p: 'classic-cotton', color: 'white', size: 'M', qty: 1 }] },
    { customer: 1, status: 'processing', payment_status: 'unpaid', daysAgo: 2,
      items: [{ p: 'cairo-24', color: 'black', size: 'M', qty: 1 }, { p: 'boxy-nagma', color: 'navy', size: 'L', qty: 1 }] },
    { customer: 2, status: 'pending', payment_status: 'unpaid', daysAgo: 0,
      items: [{ p: 'khat-arabi', color: 'offwhite', size: 'XL', qty: 1 }] },
  ];

  let seq = 0;
  for (const plan of plans) {
    const cust = data.sampleCustomers[plan.customer];
    let customer = await get('SELECT * FROM customers WHERE phone = ?', [cust.phone]);
    if (!customer) {
      const id = (await run('INSERT INTO customers (name, phone, email) VALUES (?, ?, ?)',
        [cust.name, cust.phone, cust.email])).lastInsertRowid;
      await run(`INSERT INTO addresses
        (customer_id, label, governorate, city, street, building, is_default) VALUES (?, 'البيت', ?, ?, ?, ?, 1)`,
      [id, cust.governorate, cust.city, cust.street, cust.building]);
      customer = { id };
    }
    const placed_at = new Date(Date.now() - plan.daysAgo * 864e5 - 3600e3).toISOString();
    let subtotal = 0;
    const rows = [];
    for (const item of plan.items) {
      const product = products.find((p) => p.slug === item.p);
      const variant = await get(`SELECT v.id, v.sku, v.stock, c.name AS color, s.code AS size
        FROM product_variants v JOIN colors c ON c.id = v.color_id JOIN sizes s ON s.id = v.size_id
        WHERE v.product_id = ? AND c.slug = ? AND s.code = ?`, [product.id, item.color, item.size]);
      const unit = product.sale || product.price;
      const line = unit * item.qty;
      subtotal += line;
      rows.push({ product, variant, unit, qty: item.qty, line });
    }
    const zone = await get('SELECT cost FROM shipping_zones WHERE governorate = ?', [cust.governorate]);
    const shipping = zone ? zone.cost : 6000;
    seq += 1;
    const orderId = (await run(`INSERT INTO orders
      (order_number, customer_id, status, payment_method, payment_status, subtotal, discount_total,
       shipping_total, grand_total, customer_name, phone, governorate, city, street, building,
       notes, internal_note, placed_at, updated_at, status_changed_at)
      VALUES (?, ?, ?, 'cod', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [`VY-DEMO-${String(seq).padStart(3, '0')}`,
      customer.id, plan.status, plan.payment_status, subtotal, shipping, subtotal + shipping,
      cust.name, cust.phone, cust.governorate, cust.city, cust.street, cust.building,
      null, 'طلب تجريبي (Sample data) - مش طلب حقيقي.', placed_at, placed_at, placed_at])).lastInsertRowid;
    for (const r of rows) {
      await run(`INSERT INTO order_items
        (order_id, product_id, variant_id, product_name, variant_label, sku, unit_price, quantity, line_total)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [orderId, r.product.id, r.variant.id, r.product.name,
        `${r.variant.color} / ${r.variant.size}`, r.variant.sku, r.unit, r.qty, r.line]);
      if (plan.status !== 'cancelled' && plan.status !== 'rejected') {
        await run('UPDATE product_variants SET stock = stock - ? WHERE id = ?', [r.qty, r.variant.id]);
        const after = await get('SELECT stock FROM product_variants WHERE id = ?', [r.variant.id]);
        await run(`INSERT INTO inventory_movements
          (variant_id, order_id, delta, reason, note, stock_after) VALUES (?, ?, ?, 'order', ?, ?)`,
        [r.variant.id, orderId, -r.qty, 'طلب تجريبي', after.stock]);
      }
    }
  }
}

async function seed() {
  await migrate();
  const already = Number((await get('SELECT COUNT(*) AS c FROM products')).c);
  if (already > 0) {
    console.log('[seed] products already exist - nothing seeded. Use `npm run reset` to start over.');
    await seedAdmin();
    return;
  }
  await tx(async () => {
    const products = await seedCatalog();
    await seedShipping();
    await seedCoupons();
    await seedDemoOrders(products);
  });
  await seedAdmin();
  console.log('[seed] sample catalogue, coupons, shipping zones and 3 demo orders inserted.');
}

if (require.main === module) {
  seed().then(() => process.exit(0)).catch((err) => { console.error('[seed] failed:', err); process.exit(1); });
}
module.exports = { seed };
