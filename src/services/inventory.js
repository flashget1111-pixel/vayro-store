'use strict';
const { db, transaction } = require('../db');
const { AppError } = require('../lib/errors');
const { log } = require('./audit');

/** Manual stock edit from the dashboard, always recorded as a movement. */
function setStock(variantId, newStock, { adminId, ip, note = '' }) {
  const stock = Number(newStock);
  if (!Number.isInteger(stock) || stock < 0 || stock > 100000) {
    throw new AppError(400, 'المخزون لازم يكون رقم صحيح من صفر لفوق.');
  }
  return transaction(() => {
    const variant = db.prepare(`SELECT v.*, p.name FROM product_variants v
      JOIN products p ON p.id = v.product_id WHERE v.id = ?`).get(variantId);
    if (!variant) throw new AppError(404, 'المقاس ده مش موجود.');
    const delta = stock - variant.stock;
    if (delta === 0) return { changed: false, stock };
    db.prepare('UPDATE product_variants SET stock = ? WHERE id = ?').run(stock, variantId);
    db.prepare(`INSERT INTO inventory_movements
      (variant_id, delta, reason, note, stock_after, admin_id)
      VALUES (?, ?, 'manual', ?, ?, ?)`).run(
      variantId, delta, note || `تعديل يدوي من ${variant.stock} إلى ${stock}`, stock, adminId);
    log({ actorType: 'admin', actorId: adminId, action: 'inventory.set', entity: 'variant',
      entityId: variantId, meta: { from: variant.stock, to: stock, product: variant.name }, ip });
    return { changed: true, stock, delta };
  });
}

function lowStock({ limit = 20 } = {}) {
  return db.prepare(`SELECT v.id, v.sku, v.stock, v.low_stock_threshold,
      p.name AS product_name, p.slug, c.name AS color_name, s.code AS size_code
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    JOIN colors c ON c.id = v.color_id
    JOIN sizes s ON s.id = v.size_id
    WHERE v.is_active = 1 AND v.stock <= v.low_stock_threshold
    ORDER BY v.stock ASC, p.name LIMIT ?`).all(limit);
}

function movementsFor(variantId, limit = 30) {
  return db.prepare(`SELECT m.*, a.name AS admin_name FROM inventory_movements m
    LEFT JOIN admins a ON a.id = m.admin_id
    WHERE m.variant_id = ? ORDER BY m.id DESC LIMIT ?`).all(variantId, limit);
}

module.exports = { setStock, lowStock, movementsFor };
