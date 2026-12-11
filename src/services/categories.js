'use strict';
const { db } = require('../db');
const { AppError } = require('../lib/errors');
const { log } = require('./audit');

function all() {
  return db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count
    FROM categories c ORDER BY c.sort_order, c.id`).all();
}

function slugify(value) {
  return String(value || '').trim().toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

function create({ name, description, sort_order }, { adminId, ip } = {}) {
  const clean = String(name || '').trim();
  if (clean.length < 2) throw new AppError(400, 'اسم التصنيف قصير.');
  const slug = slugify(clean) || `cat-${Date.now()}`;
  if (db.prepare('SELECT id FROM categories WHERE slug = ?').get(slug)) throw new AppError(409, 'فيه تصنيف بنفس الاسم.');
  const id = db.prepare('INSERT INTO categories (name, slug, description, sort_order) VALUES (?, ?, ?, ?)')
    .run(clean, slug, String(description || '').trim(), Number(sort_order) || 0).lastInsertRowid;
  log({ actorType: 'admin', actorId: adminId, action: 'category.create', entity: 'category', entityId: id, meta: { name: clean }, ip });
  return { id };
}

function setActive(id, isActive, { adminId, ip } = {}) {
  db.prepare('UPDATE categories SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, Number(id));
  log({ actorType: 'admin', actorId: adminId, action: 'category.toggle', entity: 'category', entityId: id, ip });
  return { ok: true };
}

function remove(id, { adminId, ip } = {}) {
  const used = db.prepare('SELECT COUNT(*) AS c FROM products WHERE category_id = ?').get(Number(id)).c;
  if (used > 0) throw new AppError(409, 'فيه منتجات في التصنيف ده. انقلها الأول أو خليه مخفي.');
  db.prepare('DELETE FROM categories WHERE id = ?').run(Number(id));
  log({ actorType: 'admin', actorId: adminId, action: 'category.delete', entity: 'category', entityId: id, ip });
  return { ok: true };
}

module.exports = { all, create, setActive, remove, slugify };
