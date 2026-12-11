'use strict';
const { db } = require('../db');
const config = require('../config');

function zones() {
  return db.prepare('SELECT * FROM shipping_zones ORDER BY id').all();
}

function zoneFor(governorate) {
  return db.prepare('SELECT * FROM shipping_zones WHERE governorate = ?').get(governorate) || null;
}

/** Shipping is free above the configured threshold, per zone. */
function shippingCost(zone, subtotal) {
  if (!zone) return config.commerce.defaultShipping;
  const freeOver = zone.free_over ?? config.commerce.freeShippingOver;
  if (freeOver && subtotal >= freeOver) return 0;
  return zone.cost;
}

const { log } = require('./audit');
const { AppError } = require('../lib/errors');

/** Saves the whole governorate table in one go: cost, delivery days and free-over per row. */
function saveAll(rows, { adminId, ip } = {}) {
  const update = db.prepare(`UPDATE shipping_zones
    SET cost = ?, free_over = ?, eta_min_days = ?, eta_max_days = ? WHERE id = ?`);
  const piastres = (value) => {
    const n = Number(String(value).replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : 0;
  };
  let changed = 0;
  db.transaction(() => {
    for (const row of rows) {
      const id = Number(row.id);
      if (!id) continue;
      const cost = piastres(row.cost);
      const freeOver = String(row.free_over || '').trim() === '' ? null : piastres(row.free_over);
      const min = Math.min(Math.max(Number(row.eta_min_days) || 1, 0), 60);
      const max = Math.min(Math.max(Number(row.eta_max_days) || min, min), 90);
      const res = update.run(cost, freeOver, min, max, id);
      if (res.changes) changed += 1;
    }
  })();
  if (changed) log({ actorType: 'admin', actorId: adminId, action: 'shipping.update', entity: 'shipping', meta: { rows: changed }, ip });
  return { changed };
}

function addZone({ governorate, cost, eta_min_days, eta_max_days }, { adminId, ip } = {}) {
  const name = String(governorate || '').trim();
  if (name.length < 2) throw new AppError(400, 'اسم المحافظة قصير.');
  const exists = db.prepare('SELECT id FROM shipping_zones WHERE governorate = ?').get(name);
  if (exists) throw new AppError(409, 'المحافظة دي موجودة بالفعل.');
  const value = Math.max(0, Math.round(Number(cost) * 100) || 0);
  const id = db.prepare('INSERT INTO shipping_zones (governorate, cost, eta_min_days, eta_max_days) VALUES (?, ?, ?, ?)')
    .run(name, value, Number(eta_min_days) || 2, Number(eta_max_days) || 5).lastInsertRowid;
  log({ actorType: 'admin', actorId: adminId, action: 'shipping.add', entity: 'shipping', entityId: id, meta: { governorate: name }, ip });
  return { id };
}

function removeZone(id, { adminId, ip } = {}) {
  const used = db.prepare("SELECT COUNT(*) AS c FROM orders WHERE governorate = (SELECT governorate FROM shipping_zones WHERE id = ?)").get(id).c;
  if (used > 0) throw new AppError(409, 'المحافظة دي فيها طلبات قديمة، فمش بنمسحها.');
  db.prepare('DELETE FROM shipping_zones WHERE id = ?').run(id);
  log({ actorType: 'admin', actorId: adminId, action: 'shipping.delete', entity: 'shipping', entityId: id, ip });
  return { ok: true };
}

module.exports = { zones, zoneFor, shippingCost, saveAll, addZone, removeZone };
