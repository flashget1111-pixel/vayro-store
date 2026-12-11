'use strict';
const { all, get, run } = require('../db');
const config = require('../config');
const { log } = require('./audit');
const { AppError } = require('../lib/errors');

async function zones() {
  return all('SELECT * FROM shipping_zones ORDER BY id');
}

async function zoneFor(governorate) {
  return (await get('SELECT * FROM shipping_zones WHERE governorate = ?', [governorate])) || null;
}

/** Shipping is free above the configured threshold, per zone. */
function shippingCost(zone, subtotal) {
  if (!zone) return config.commerce.defaultShipping;
  const freeOver = zone.free_over ?? config.commerce.freeShippingOver;
  if (freeOver && subtotal >= freeOver) return 0;
  return zone.cost;
}

/** Saves the whole governorate table in one go: cost, delivery days and free-over per row. */
async function saveAll(rows, { adminId, ip } = {}) {
  const piastres = (value) => {
    const n = Number(String(value).replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : 0;
  };
  let changed = 0;
  for (const row of rows) {
    const id = Number(row.id);
    if (!id) continue;
    const cost = piastres(row.cost);
    const freeOver = String(row.free_over || '').trim() === '' ? null : piastres(row.free_over);
    const min = Math.min(Math.max(Number(row.eta_min_days) || 1, 0), 60);
    const max = Math.min(Math.max(Number(row.eta_max_days) || min, min), 90);
    const res = await run('UPDATE shipping_zones SET cost = ?, free_over = ?, eta_min_days = ?, eta_max_days = ? WHERE id = ?',
      [cost, freeOver, min, max, id]);
    if (res.changes) changed += 1;
  }
  if (changed) await log({ actorType: 'admin', actorId: adminId, action: 'shipping.update', entity: 'shipping', meta: { rows: changed }, ip });
  return { changed };
}

async function addZone({ governorate, cost, eta_min_days, eta_max_days }, { adminId, ip } = {}) {
  const name = String(governorate || '').trim();
  if (name.length < 2) throw new AppError(400, 'اسم المحافظة قصير.');
  const exists = await get('SELECT id FROM shipping_zones WHERE governorate = ?', [name]);
  if (exists) throw new AppError(409, 'المحافظة دي موجودة بالفعل.');
  const value = Math.max(0, Math.round(Number(cost) * 100) || 0);
  const res = await run('INSERT INTO shipping_zones (governorate, cost, eta_min_days, eta_max_days) VALUES (?, ?, ?, ?)',
    [name, value, Number(eta_min_days) || 2, Number(eta_max_days) || 5]);
  await log({ actorType: 'admin', actorId: adminId, action: 'shipping.add', entity: 'shipping', entityId: res.lastInsertRowid, meta: { governorate: name }, ip });
  return { id: res.lastInsertRowid };
}

async function removeZone(id, { adminId, ip } = {}) {
  const zone = await get('SELECT governorate FROM shipping_zones WHERE id = ?', [id]);
  if (!zone) throw new AppError(404, 'المحافظة مش موجودة.');
  const used = (await get('SELECT COUNT(*) AS c FROM orders WHERE governorate = ?', [zone.governorate])).c;
  if (Number(used) > 0) throw new AppError(409, 'المحافظة دي فيها طلبات قديمة، فمش بنمسحها.');
  await run('DELETE FROM shipping_zones WHERE id = ?', [id]);
  await log({ actorType: 'admin', actorId: adminId, action: 'shipping.delete', entity: 'shipping', entityId: id, ip });
  return { ok: true };
}

module.exports = { zones, zoneFor, shippingCost, saveAll, addZone, removeZone };
