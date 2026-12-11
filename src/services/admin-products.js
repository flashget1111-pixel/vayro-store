'use strict';
const { z } = require('zod');
const { all, get: dbGet, run, tx } = require('../db');
const { AppError } = require('../lib/errors');
const { toPiasters } = require('../lib/money');
const { log } = require('./audit');

const productSchema = z.object({
  name: z.string().trim().min(3, 'اسم المنتج قصير جداً').max(120),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'الرابط لازم يكون حروف إنجليزي صغيرة وأرقام وشُرَط').max(120).optional(),
  sku: z.string().trim().min(3, 'كود المنتج مطلوب').max(40).regex(/^[A-Za-z0-9\-_]+$/, 'الكود بحروف وأرقام وشُرَط بس'),
  description: z.string().trim().max(4000).optional().default(''),
  material: z.string().trim().max(160).optional().default(''),
  category_id: z.coerce.number().int().positive('اختار التصنيف'),
  base_price: z.string().trim().min(1, 'السعر مطلوب'),
  sale_price: z.string().trim().optional().default(''),
  status: z.enum(['active', 'draft', 'archived']).default('active'),
  is_featured: z.coerce.boolean().optional().default(false),
});

function slugify(input) {
  return String(input || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80);
}

function parseProduct(body) {
  const parsed = productSchema.safeParse(body);
  if (!parsed.success) {
    const errors = {};
    for (const issue of parsed.error.issues) errors[issue.path[0]] = issue.message;
    return { ok: false, errors };
  }
  const data = parsed.data;
  const base = toPiasters(data.base_price);
  const sale = data.sale_price ? toPiasters(data.sale_price) : null;
  if (base == null || base <= 0) return { ok: false, errors: { base_price: 'اكتب سعر صحيح' } };
  if (data.sale_price && sale == null) return { ok: false, errors: { sale_price: 'سعر الخصم مش صحيح' } };
  if (sale != null && sale >= base) return { ok: false, errors: { sale_price: 'سعر الخصم لازم يكون أقل من السعر الأصلي' } };
  const slug = slugify(data.slug || data.name);
  if (!slug) return { ok: false, errors: { slug: 'اكتب رابط بالإنجليزي' } };
  return { ok: true, data: { ...data, base_price: base, sale_price: sale, slug } };
}

const isUnique = (err) => err && (err.code === '23505' || /UNIQUE|duplicate key/i.test(String(err.message)));

async function list({ q = '', status = '', page = 1, perPage = 20 } = {}) {
  const where = [];
  const params = [];
  if (q) { where.push('(p.name ILIKE ? OR p.sku ILIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  if (['active', 'draft', 'archived'].includes(status)) { where.push('p.status = ?'); params.push(status); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = Number((await dbGet(`SELECT COUNT(*) AS c FROM products p ${whereSql}`, params)).c);
  const limit = Math.min(Math.max(Number(perPage) || 20, 1), 100);
  const pages = Math.max(1, Math.ceil(total / limit));
  const current = Math.min(Math.max(Number(page) || 1, 1), pages);
  const rows = await all(`SELECT p.id, p.name, p.sku, p.slug, p.status, p.base_price, p.sale_price,
      p.is_featured, cat.name AS category_name,
      (SELECT path FROM product_images WHERE product_id = p.id ORDER BY position LIMIT 1) AS image,
      (SELECT COALESCE(SUM(stock), 0) FROM product_variants WHERE product_id = p.id) AS stock,
      (SELECT COUNT(*) FROM product_variants WHERE product_id = p.id) AS variant_count
    FROM products p JOIN categories cat ON cat.id = p.category_id
    ${whereSql} ORDER BY p.updated_at DESC, p.id DESC LIMIT ? OFFSET ?`,
  [...params, limit, (current - 1) * limit]);
  return { rows, total, page: current, pages };
}

async function get(id) {
  const product = await dbGet('SELECT * FROM products WHERE id = ?', [id]);
  if (!product) return null;
  product.images = await all('SELECT * FROM product_images WHERE product_id = ? ORDER BY position, id', [id]);
  product.variants = await all(`SELECT v.*, c.name AS color_name, c.hex AS color_hex, c.slug AS color_slug,
      s.code AS size_code, s.sort_order
    FROM product_variants v JOIN colors c ON c.id = v.color_id JOIN sizes s ON s.id = v.size_id
    WHERE v.product_id = ? ORDER BY c.id, s.sort_order`, [id]);
  return product;
}

async function create(body, { adminId, ip }) {
  const parsed = parseProduct(body);
  if (!parsed.ok) return parsed;
  const d = parsed.data;
  try {
    const id = await tx(async (t) => {
      const inserted = await t.run(`INSERT INTO products
          (sku, slug, name, description, category_id, base_price, sale_price, status, is_featured, material)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [d.sku, d.slug, d.name, d.description, d.category_id, d.base_price,
        d.sale_price, d.status, d.is_featured ? 1 : 0, d.material]);
      const productId = inserted.lastInsertRowid;
      const colors = await t.all('SELECT id FROM colors');
      const sizes = await t.all('SELECT id FROM sizes');
      for (const c of colors) {
        for (const s of sizes) {
          await t.run(`INSERT INTO product_variants
            (product_id, color_id, size_id, sku, stock) VALUES (?, ?, ?, ?, 0)`,
          [productId, c.id, s.id, `${d.sku}-${c.id}-${s.id}`]);
        }
      }
      await log({ actorType: 'admin', actorId: adminId, action: 'product.create', entity: 'product',
        entityId: productId, meta: { name: d.name, sku: d.sku }, ip });
      return productId;
    });
    return { ok: true, id };
  } catch (err) {
    if (isUnique(err)) return { ok: false, errors: { sku: 'الكود أو الرابط مستخدم قبل كده' } };
    throw err;
  }
}

async function update(id, body, { adminId, ip }) {
  const existing = await dbGet('SELECT * FROM products WHERE id = ?', [id]);
  if (!existing) throw new AppError(404, 'المنتج مش موجود.');
  const parsed = parseProduct(body);
  if (!parsed.ok) return parsed;
  const d = parsed.data;
  try {
    await run(`UPDATE products SET sku = ?, slug = ?, name = ?, description = ?, category_id = ?,
        base_price = ?, sale_price = ?, status = ?, is_featured = ?, material = ?, updated_at = ?
        WHERE id = ?`,
    [d.sku, d.slug, d.name, d.description, d.category_id, d.base_price,
      d.sale_price, d.status, d.is_featured ? 1 : 0, d.material, new Date().toISOString(), id]);
  } catch (err) {
    if (isUnique(err)) return { ok: false, errors: { sku: 'الكود أو الرابط مستخدم قبل كده' } };
    throw err;
  }
  await log({ actorType: 'admin', actorId: adminId, action: 'product.update', entity: 'product',
    entityId: id, meta: { name: d.name }, ip });
  return { ok: true, id };
}

async function setStatus(id, status, { adminId, ip }) {
  if (!['active', 'draft', 'archived'].includes(status)) throw new AppError(400, 'حالة غير معروفة.');
  await run('UPDATE products SET status = ?, updated_at = ? WHERE id = ?',
    [status, new Date().toISOString(), id]);
  await log({ actorType: 'admin', actorId: adminId, action: 'product.status', entity: 'product', entityId: id,
    meta: { status }, ip });
}

async function addImages(productId, files, { adminId, ip }) {
  const product = await dbGet('SELECT id, name FROM products WHERE id = ?', [productId]);
  if (!product) throw new AppError(404, 'المنتج مش موجود.');
  const max = Number((await dbGet('SELECT COALESCE(MAX(position), -1) AS p FROM product_images WHERE product_id = ?', [productId])).p);
  let i = 0;
  for (const file of files) {
    await run('INSERT INTO product_images (product_id, path, alt, position) VALUES (?, ?, ?, ?)',
      [productId, `/uploads/${file.filename}`, `${product.name} - صورة ${max + i + 2}`, max + i + 1]);
    i += 1;
  }
  await log({ actorType: 'admin', actorId: adminId, action: 'product.images', entity: 'product',
    entityId: productId, meta: { added: files.length }, ip });
  return i;
}

async function deleteImage(imageId, { adminId, ip, productId = null }) {
  const image = await dbGet('SELECT * FROM product_images WHERE id = ?', [imageId]);
  if (!image || (productId != null && Number(image.product_id) !== Number(productId))) {
    throw new AppError(404, 'الصورة مش موجودة.');
  }
  await run('DELETE FROM product_images WHERE id = ?', [imageId]);
  await log({ actorType: 'admin', actorId: adminId, action: 'product.image.delete', entity: 'product',
    entityId: image.product_id, meta: { path: image.path }, ip });
  return image;
}

async function updateVariant(variantId, body, { adminId, ip, productId = null }) {
  const variant = await dbGet('SELECT * FROM product_variants WHERE id = ?', [variantId]);
  if (!variant || (productId != null && Number(variant.product_id) !== Number(productId))) {
    throw new AppError(404, 'المقاس ده مش موجود.');
  }
  const stock = Number(body.stock);
  if (!Number.isInteger(stock) || stock < 0 || stock > 100000) throw new AppError(400, 'المخزون غير صحيح.');
  const price = body.price_override === '' || body.price_override == null
    ? null : toPiasters(body.price_override);
  const threshold = Number(body.low_stock_threshold);
  return tx(async (t) => {
    // Lock the variant row so a concurrent manual edit cannot lose a delta.
    const locked = await t.get('SELECT * FROM product_variants WHERE id = ? FOR UPDATE', [variantId]);
    if (stock !== locked.stock) {
      await t.run('UPDATE product_variants SET stock = ? WHERE id = ?', [stock, variantId]);
      await t.run(`INSERT INTO inventory_movements (variant_id, delta, reason, note, stock_after, admin_id)
        VALUES (?, ?, 'manual', ?, ?, ?)`,
      [variantId, stock - locked.stock, 'تعديل من صفحة المنتج', stock, adminId]);
    }
    await t.run('UPDATE product_variants SET price_override = ?, low_stock_threshold = ? WHERE id = ?',
      [price, Number.isFinite(threshold) && threshold >= 0 ? threshold : variant.low_stock_threshold, variantId]);
    await log({ actorType: 'admin', actorId: adminId, action: 'variant.update', entity: 'variant',
      entityId: variantId, meta: { stock, price }, ip });
    return { ok: true };
  });
}

/** Price straight from the products list, in pounds from the form and piastres in the database. */
async function setPrice(id, { base_price, sale_price }, { adminId, ip } = {}) {
  const product = await dbGet('SELECT * FROM products WHERE id = ?', [Number(id)]);
  if (!product) throw new AppError(404, 'المنتج مش موجود.');
  const parse = (value) => {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    const n = Number(String(value).replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : null;
  };
  const base = parse(base_price);
  const sale = parse(sale_price);
  if (!base) throw new AppError(400, 'السعر لازم يكون رقم أكبر من صفر.');
  if (sale && sale >= base) throw new AppError(400, 'سعر الخصم لازم يكون أقل من السعر الأصلي.');
  await run('UPDATE products SET base_price = ?, sale_price = ?, updated_at = ? WHERE id = ?',
    [base, sale, new Date().toISOString(), product.id]);
  await log({ actorType: 'admin', actorId: adminId, action: 'product.price', entity: 'product', entityId: product.id,
    meta: { from: product.base_price, to: base, sale }, ip });
  return { ok: true };
}

async function remove(id, { adminId, ip }) {
  const used = Number((await dbGet('SELECT COUNT(*) AS c FROM order_items WHERE product_id = ?', [id])).c);
  if (used > 0) {
    throw new AppError(409, 'المنتج ده موجود في طلبات قديمة، فمش بنمسحه. تقدر تخليه Archived.');
  }
  await tx(async (t) => {
    await t.run('DELETE FROM product_images WHERE product_id = ?', [id]);
    await t.run('DELETE FROM product_variants WHERE product_id = ?', [id]);
    await t.run('DELETE FROM products WHERE id = ?', [id]);
    await log({ actorType: 'admin', actorId: adminId, action: 'product.delete', entity: 'product', entityId: id, ip });
  });
  return { ok: true };
}

module.exports = { list, get, create, update, setStatus, setPrice, addImages, deleteImage, updateVariant, remove, slugify };
