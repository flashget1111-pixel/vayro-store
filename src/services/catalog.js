'use strict';
const { db } = require('../db');

const PRICE = 'COALESCE(p.sale_price, p.base_price)';
const SOLD = `(SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi
  JOIN orders o ON o.id = oi.order_id
  WHERE oi.product_id = p.id AND o.status NOT IN ('cancelled', 'rejected'))`;

const SORTS = {
  newest: 'p.created_at DESC, p.id DESC',
  price_asc: `${PRICE} ASC`,
  price_desc: `${PRICE} DESC`,
  best: `${SOLD} DESC, p.created_at DESC`,
  featured: 'p.is_featured DESC, p.created_at DESC',
};

function placeholders(n) { return new Array(n).fill('?').join(','); }

/** Attach the colours and in-stock sizes of each card, in two queries total. */
function attachMeta(rows) {
  if (!rows.length) return rows;
  const ids = rows.map((r) => r.id);
  const colors = db.prepare(`
    SELECT DISTINCT v.product_id, c.slug, c.name, c.hex
    FROM product_variants v JOIN colors c ON c.id = v.color_id
    WHERE v.product_id IN (${placeholders(ids.length)}) AND v.is_active = 1
    ORDER BY c.id`).all(...ids);
  const sizes = db.prepare(`
    SELECT DISTINCT v.product_id, s.code, s.sort_order
    FROM product_variants v JOIN sizes s ON s.id = v.size_id
    WHERE v.product_id IN (${placeholders(ids.length)}) AND v.is_active = 1 AND v.stock > 0
    ORDER BY s.sort_order`).all(...ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const r of rows) { r.colors = []; r.sizes = []; }
  for (const c of colors) byId.get(c.product_id)?.colors.push({ slug: c.slug, name: c.name, hex: c.hex });
  for (const s of sizes) byId.get(s.product_id)?.sizes.push(s.code);
  return rows;
}

function listProducts(opts = {}) {
  const {
    q = '', category = '', colors = [], sizes = [], minPrice = null, maxPrice = null,
    sort = 'newest', onSale = false, inStock = false, page = 1, perPage = 12,
  } = opts;

  const where = ["p.status = 'active'"];
  const params = [];
  if (category) { where.push('cat.slug = ?'); params.push(category); }
  if (q) {
    const like = `%${q}%`;
    where.push('(p.name LIKE ? OR p.description LIKE ? OR p.sku LIKE ?)');
    params.push(like, like, like);
  }
  if (colors.length) {
    where.push(`EXISTS (SELECT 1 FROM product_variants v JOIN colors c2 ON c2.id = v.color_id
      WHERE v.product_id = p.id AND c2.slug IN (${placeholders(colors.length)}))`);
    params.push(...colors);
  }
  if (sizes.length) {
    where.push(`EXISTS (SELECT 1 FROM product_variants v JOIN sizes s2 ON s2.id = v.size_id
      WHERE v.product_id = p.id AND s2.code IN (${placeholders(sizes.length)}))`);
    params.push(...sizes);
  }
  if (minPrice != null) { where.push(`${PRICE} >= ?`); params.push(minPrice); }
  if (maxPrice != null) { where.push(`${PRICE} <= ?`); params.push(maxPrice); }
  if (onSale) where.push('p.sale_price IS NOT NULL');
  if (inStock) where.push('EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.stock > 0 AND v.is_active = 1)');

  const whereSql = where.join(' AND ');
  const orderSql = SORTS[sort] || SORTS.newest;
  const total = db.prepare(`SELECT COUNT(*) AS c FROM products p
    JOIN categories cat ON cat.id = p.category_id WHERE ${whereSql}`).get(...params).c;

  const limit = Math.min(Math.max(Number(perPage) || 12, 1), 48);
  const pages = Math.max(1, Math.ceil(total / limit));
  const current = Math.min(Math.max(Number(page) || 1, 1), pages);

  const items = db.prepare(`SELECT p.id, p.name, p.slug, p.base_price, p.sale_price,
      p.is_featured, p.created_at, p.material,
      cat.name AS category_name, cat.slug AS category_slug,
      (SELECT path FROM product_images WHERE product_id = p.id ORDER BY position LIMIT 1) AS image,
      (SELECT COALESCE(SUM(stock), 0) FROM product_variants WHERE product_id = p.id AND is_active = 1) AS stock,
      ${SOLD} AS sold
    FROM products p JOIN categories cat ON cat.id = p.category_id
    WHERE ${whereSql}
    ORDER BY ${orderSql}
    LIMIT ? OFFSET ?`).all(...params, limit, (current - 1) * limit);

  attachMeta(items);
  return { items, total, page: current, pages, perPage: limit };
}

function getProduct(slug) {
  const product = db.prepare(`SELECT p.*, cat.name AS category_name, cat.slug AS category_slug
    FROM products p JOIN categories cat ON cat.id = p.category_id
    WHERE p.slug = ? AND p.status = 'active'`).get(slug);
  if (!product) return null;

  product.images = db.prepare(
    'SELECT id, path, alt FROM product_images WHERE product_id = ? ORDER BY position, id').all(product.id);
  const variants = db.prepare(`SELECT v.id, v.sku, v.stock, v.price_override,
      c.id AS color_id, c.slug AS color_slug, c.name AS color_name, c.hex AS color_hex,
      s.code AS size_code, s.label AS size_label, s.sort_order AS size_sort
    FROM product_variants v
    JOIN colors c ON c.id = v.color_id
    JOIN sizes s ON s.id = v.size_id
    WHERE v.product_id = ? AND v.is_active = 1
    ORDER BY c.id, s.sort_order`).all(product.id);

  const price = product.sale_price ?? product.base_price;
  const byColor = new Map();
  for (const v of variants) {
    if (!byColor.has(v.color_slug)) {
      byColor.set(v.color_slug, {
        slug: v.color_slug, name: v.color_name, hex: v.color_hex, sizes: [], stock: 0,
      });
    }
    const color = byColor.get(v.color_slug);
    color.sizes.push({
      code: v.size_code, label: v.size_label, stock: v.stock,
      variantId: v.id, sku: v.sku, price: v.price_override ?? price,
    });
    color.stock += v.stock;
  }
  product.colors = [...byColor.values()];
  product.price = price;
  product.totalStock = variants.reduce((sum, v) => sum + v.stock, 0);
  product.related = db.prepare(`SELECT p.id, p.name, p.slug, p.base_price, p.sale_price,
      (SELECT path FROM product_images WHERE product_id = p.id ORDER BY position LIMIT 1) AS image
    FROM products p
    WHERE p.status = 'active' AND p.category_id = ? AND p.id <> ?
    ORDER BY p.created_at DESC LIMIT 4`).all(product.category_id, product.id);
  return product;
}

function facets() {
  const categories = db.prepare(`SELECT cat.slug, cat.name, COUNT(p.id) AS count
    FROM categories cat LEFT JOIN products p ON p.category_id = cat.id AND p.status = 'active'
    WHERE cat.is_active = 1 GROUP BY cat.id ORDER BY cat.sort_order`).all();
  const colors = db.prepare(`SELECT c.slug, c.name, c.hex, COUNT(DISTINCT v.product_id) AS count
    FROM colors c JOIN product_variants v ON v.color_id = c.id
    JOIN products p ON p.id = v.product_id AND p.status = 'active'
    GROUP BY c.id ORDER BY c.id`).all();
  const sizes = db.prepare(`SELECT s.code, s.label, COUNT(DISTINCT v.product_id) AS count
    FROM sizes s JOIN product_variants v ON v.size_id = s.id
    JOIN products p ON p.id = v.product_id AND p.status = 'active'
    GROUP BY s.id ORDER BY s.sort_order`).all();
  const price = db.prepare(`SELECT MIN(${PRICE}) AS min, MAX(${PRICE}) AS max
    FROM products p WHERE p.status = 'active'`).get();
  return { categories, colors, sizes, price };
}

function categoryBySlug(slug) {
  return db.prepare('SELECT * FROM categories WHERE slug = ? AND is_active = 1').get(slug);
}

function allCategories() {
  return db.prepare('SELECT * FROM categories WHERE is_active = 1 ORDER BY sort_order').all();
}

module.exports = { listProducts, getProduct, facets, categoryBySlug, allCategories };
