'use strict';
const { all, get, run } = require('../db');
const { AppError } = require('../lib/errors');
const { invalidate } = require('../lib/request-cache');
const { log } = require('./audit');

async function allCategories() {
  return all(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count
    FROM categories c ORDER BY c.sort_order, c.id`);
}

function slugify(value) {
  return String(value || '').trim().toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

async function create({ name, description, sort_order }, { adminId, ip } = {}) {
  invalidate('navCategories');
  const clean = String(name || '').trim();
  if (clean.length < 2) throw new AppError(400, 'اسم التصنيف قصير.');
  const slug = slugify(clean) || `cat-${Date.now()}`;
  if (await get('SELECT id FROM categories WHERE slug = ?', [slug])) throw new AppError(409, 'فيه تصنيف بنفس الاسم.');
  const res = await run('INSERT INTO categories (name, slug, description, sort_order) VALUES (?, ?, ?, ?)',
    [clean, slug, String(description || '').trim(), Number(sort_order) || 0]);
  await log({ actorType: 'admin', actorId: adminId, action: 'category.create', entity: 'category', entityId: res.lastInsertRowid, meta: { name: clean }, ip });
  return { id: res.lastInsertRowid };
}

async function setActive(id, isActive, { adminId, ip } = {}) {
  invalidate('navCategories');
  await run('UPDATE categories SET is_active = ? WHERE id = ?', [isActive ? 1 : 0, Number(id)]);
  await log({ actorType: 'admin', actorId: adminId, action: 'category.toggle', entity: 'category', entityId: id, ip });
  return { ok: true };
}

async function remove(id, { adminId, ip } = {}) {
  invalidate('navCategories');
  const used = (await get('SELECT COUNT(*) AS c FROM products WHERE category_id = ?', [Number(id)])).c;
  if (Number(used) > 0) throw new AppError(409, 'فيه منتجات في التصنيف ده. انقلها الأول أو خليه مخفي.');
  await run('DELETE FROM categories WHERE id = ?', [Number(id)]);
  await log({ actorType: 'admin', actorId: adminId, action: 'category.delete', entity: 'category', entityId: id, ip });
  return { ok: true };
}

module.exports = { all: allCategories, create, setActive, remove, slugify };
