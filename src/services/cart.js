'use strict';
const { all, get, run } = require('../db');
const { AppError } = require('../lib/errors');
const { validateCoupon } = require('./coupons');
const { zoneFor, shippingCost } = require('./shipping');

const ITEM_SELECT = `
  SELECT ci.id AS item_id, ci.quantity, ci.added_at,
    v.id AS variant_id, v.stock, v.sku, v.is_active AS variant_active,
    p.id AS product_id, p.name AS product_name, p.slug AS product_slug,
    p.status AS product_status, p.category_id,
    COALESCE(v.price_override, p.sale_price, p.base_price) AS unit_price,
    c.name AS color_name, c.hex AS color_hex, s.code AS size_code,
    (SELECT path FROM product_images WHERE product_id = p.id ORDER BY position LIMIT 1) AS image
  FROM cart_items ci
  JOIN product_variants v ON v.id = ci.variant_id
  JOIN products p ON p.id = v.product_id
  JOIN colors c ON c.id = v.color_id
  JOIN sizes s ON s.id = v.size_id
  WHERE ci.cart_id = ?
  ORDER BY ci.added_at, ci.id`;

async function ensureCart(cartId) {
  await run('INSERT INTO carts (id) VALUES (?) ON CONFLICT (id) DO NOTHING', [cartId]);
  return cartId;
}

async function itemsFor(cartId) {
  const items = await all(ITEM_SELECT, [cartId]);
  for (const item of items) {
    item.line_total = item.unit_price * item.quantity;
    item.unavailable = item.product_status !== 'active' || !item.variant_active;
    item.stock_short = !item.unavailable && item.quantity > item.stock;
  }
  return items;
}

/** Cart with totals. Shipping is only calculated once a governorate is chosen. */
async function getCart(cartId, { governorate = '' } = {}) {
  const cart = await get('SELECT * FROM carts WHERE id = ?', [cartId]);
  if (!cart) {
    return { id: cartId, items: [], count: 0, subtotal: 0, discount: 0, shipping: null,
      total: 0, coupon: null, couponCode: null, couponError: null, zone: null, hasIssues: false };
  }
  const items = await itemsFor(cartId);
  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  let discount = 0;
  let coupon = null;
  let couponError = null;
  if (cart.coupon_code) {
    const result = await validateCoupon(cart.coupon_code, items);
    if (result.ok) { coupon = result.coupon; discount = result.discount; }
    else couponError = result.error;
  }
  const zone = governorate ? await zoneFor(governorate) : null;
  const shipping = zone ? shippingCost(zone, subtotal) : null;
  return {
    id: cartId,
    items,
    count: items.reduce((sum, i) => sum + i.quantity, 0),
    subtotal,
    discount,
    shipping,
    total: subtotal - discount + (shipping ?? 0),
    coupon,
    couponCode: cart.coupon_code,
    couponError,
    zone,
    hasIssues: items.some((i) => i.unavailable || i.stock_short),
  };
}

async function countItems(cartId) {
  if (!cartId) return 0;
  const row = await get('SELECT COALESCE(SUM(quantity), 0) AS c FROM cart_items WHERE cart_id = ?', [cartId]);
  return Number(row.c);
}

async function addItem(cartId, variantId, quantity = 1) {
  await ensureCart(cartId);
  const asNumber = Number(quantity);
  if (!Number.isInteger(asNumber) || asNumber < 1 || asNumber > 20) throw new AppError(400, 'الكمية غير صحيحة.');
  const qty = asNumber;
  const variant = await get(`SELECT v.*, p.status AS product_status, p.base_price, p.sale_price, p.name
    FROM product_variants v JOIN products p ON p.id = v.product_id
    WHERE v.id = ?`, [variantId]);
  if (!variant || variant.product_status !== 'active' || !variant.is_active) {
    throw new AppError(404, 'المنتج ده مش متاح دلوقتي.');
  }
  const existing = await get('SELECT quantity FROM cart_items WHERE cart_id = ? AND variant_id = ?', [cartId, variantId]);
  const target = (existing?.quantity || 0) + qty;
  if (target > variant.stock) {
    throw new AppError(409, variant.stock === 0
      ? 'المقاس واللون دول خلصوا من المخزون.'
      : `المتاح ${variant.stock} قطعة بس من المقاس واللون دول.`);
  }
  const price = variant.price_override ?? variant.sale_price ?? variant.base_price;
  await run(`INSERT INTO cart_items (cart_id, variant_id, quantity, unit_price)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (cart_id, variant_id)
      DO UPDATE SET quantity = EXCLUDED.quantity, unit_price = EXCLUDED.unit_price`,
  [cartId, variantId, target, price]);
  await run('UPDATE carts SET updated_at = ? WHERE id = ?', [new Date().toISOString(), cartId]);
  return { quantity: target, stock: variant.stock };
}

async function currentQuantity(cartId, variantId) {
  const row = await get('SELECT quantity FROM cart_items WHERE cart_id = ? AND variant_id = ?', [cartId, variantId]);
  return row ? row.quantity : 0;
}

async function setQuantity(cartId, variantId, quantity) {
  const qty = Number(quantity);
  if (!Number.isInteger(qty)) throw new AppError(400, 'الكمية غير صحيحة.');
  if (qty <= 0) {
    return removeItem(cartId, variantId);
  }
  if (qty > 20) throw new AppError(400, 'الكمية غير صحيحة.');
  const variant = await get('SELECT stock, is_active FROM product_variants WHERE id = ?', [variantId]);
  if (!variant) throw new AppError(404, 'المنتج ده مش موجود.');
  if (qty > variant.stock) {
    throw new AppError(409, `المتاح ${variant.stock} قطعة بس من المقاس واللون دول.`);
  }
  await run('UPDATE cart_items SET quantity = ? WHERE cart_id = ? AND variant_id = ?', [Math.min(qty, 20), cartId, variantId]);
  return { quantity: qty };
}

async function removeItem(cartId, variantId) {
  await run('DELETE FROM cart_items WHERE cart_id = ? AND variant_id = ?', [cartId, variantId]);
  return { removed: true };
}

async function clear(cartId) {
  await run('DELETE FROM cart_items WHERE cart_id = ?', [cartId]);
  await run('UPDATE carts SET coupon_code = NULL WHERE id = ?', [cartId]);
}

async function applyCoupon(cartId, code) {
  await ensureCart(cartId);
  const items = await itemsFor(cartId);
  if (!items.length) return { ok: false, error: 'السلة فاضية.' };
  const result = await validateCoupon(code, items);
  if (!result.ok) return result;
  await run('UPDATE carts SET coupon_code = ? WHERE id = ?', [result.coupon.code, cartId]);
  return result;
}

async function removeCoupon(cartId) {
  await run('UPDATE carts SET coupon_code = NULL WHERE id = ?', [cartId]);
}

module.exports = { ensureCart, getCart, itemsFor, countItems, addItem, currentQuantity, setQuantity, removeItem, clear, applyCoupon, removeCoupon };
