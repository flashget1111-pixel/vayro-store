'use strict';
const { all, get, run, tx } = require('../db');
const { AppError } = require('../lib/errors');
const { log } = require('./audit');

/** Manual stock edit from the dashboard, always recorded as a movement. */
async function setStock(variantId, newStock, { adminId, ip, note = '' }) {
  const stock = Number(newStock);
  if (!Number.isInteger(stock) || stock < 0 || stock > 100000) {
    throw new AppError(400, 'المخزون لازم يكون رقم صحيح من صفر لفوق.');
  }
  return tx(async (t) => {
    // Lock the row so two edits cannot interleave and write the wrong delta.
    const variant = await t.get(`SELECT v.*, p.name FROM product_variants v
      JOIN products p ON p.id = v.product_id WHERE v.id = ? FOR UPDATE OF v`, [variantId]);
    if (!variant) throw new AppError(404, 'المقاس ده مش موجود.');
    const delta = stock - variant.stock;
    if (delta === 0) return { changed: false, stock };
    await t.run('UPDATE product_variants SET stock = ? WHERE id = ?', [stock, variantId]);
    await t.run(`INSERT INTO inventory_movements
      (variant_id, delta, reason, note, stock_after, admin_id)
      VALUES (?, ?, 'manual', ?, ?, ?)`,
    [variantId, delta, note || `تعديل يدوي من ${variant.stock} إلى ${stock}`, stock, adminId]);
    await log({ client: t, actorType: 'admin', actorId: adminId, action: 'inventory.set', entity: 'variant',
      entityId: variantId, meta: { from: variant.stock, to: stock, product: variant.name }, ip });
    return { changed: true, stock, delta };
  });
}

async function lowStock({ limit = 20 } = {}) {
  return all(`SELECT v.id, v.sku, v.stock, v.low_stock_threshold,
      p.name AS product_name, p.slug, c.name AS color_name, s.code AS size_code
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    JOIN colors c ON c.id = v.color_id
    JOIN sizes s ON s.id = v.size_id
    WHERE v.is_active = 1 AND v.stock <= v.low_stock_threshold
    ORDER BY v.stock ASC, p.name LIMIT ?`, [limit]);
}

async function movementsFor(variantId, limit = 30) {
  return all(`SELECT m.*, a.name AS admin_name FROM inventory_movements m
    LEFT JOIN admins a ON a.id = m.admin_id
    WHERE m.variant_id = ? ORDER BY m.id DESC LIMIT ?`, [variantId, limit]);
}

module.exports = { setStock, lowStock, movementsFor };
