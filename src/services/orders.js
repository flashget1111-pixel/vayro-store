'use strict';
const { all, get: dbGet, run, tx } = require('../db');
const { AppError } = require('../lib/errors');
const { log } = require('./audit');

const STATUSES = ['pending', 'awaiting_transfer', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'rejected'];
const CLOSED = ['cancelled', 'rejected'];

async function list({ q = '', status = '', payment = '', page = 1, perPage = 20, from = '', to = '' } = {}) {
  const where = [];
  const params = [];
  if (q) {
    const like = `%${q}%`;
    where.push('(o.order_number LIKE ? OR o.customer_name LIKE ? OR o.phone LIKE ?)');
    params.push(like, like, like);
  }
  if (status && STATUSES.includes(status)) { where.push('o.status = ?'); params.push(status); }
  if (payment && ['cod', 'instapay', 'wallet'].includes(payment)) { where.push('o.payment_method = ?'); params.push(payment); }
  if (from) { where.push('o.placed_at >= ?'); params.push(from); }
  if (to) { where.push('o.placed_at <= ?'); params.push(to); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = Number((await dbGet(`SELECT COUNT(*) AS c FROM orders o ${whereSql}`, params)).c);
  const limit = Math.min(Math.max(Number(perPage) || 20, 1), 100);
  const pages = Math.max(1, Math.ceil(total / limit));
  const current = Math.min(Math.max(Number(page) || 1, 1), pages);
  const rows = await all(`SELECT o.id, o.order_number, o.status, o.payment_status, o.grand_total,
      o.customer_name, o.phone, o.governorate, o.placed_at,
      (SELECT COALESCE(SUM(quantity), 0) FROM order_items WHERE order_id = o.id) AS item_count
    FROM orders o ${whereSql}
    ORDER BY o.placed_at DESC, o.id DESC
    LIMIT ? OFFSET ?`, [...params, limit, (current - 1) * limit]);
  return { rows, total, page: current, pages, perPage: limit };
}

async function get(id) {
  const order = await dbGet('SELECT * FROM orders WHERE id = ?', [id]);
  if (!order) return null;
  order.items = await all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', [id]);
  order.customer_notes = order.notes;
  order.notes = await all(`SELECT n.*, a.name AS admin_name FROM order_notes n
    LEFT JOIN admins a ON a.id = n.admin_id WHERE n.order_id = ? ORDER BY n.id DESC`, [id]);
  order.movements = await all(`SELECT m.*, v.sku FROM inventory_movements m
    JOIN product_variants v ON v.id = m.variant_id WHERE m.order_id = ? ORDER BY m.id`, [id]);
  order.itemCount = order.items.reduce((s, i) => s + i.quantity, 0);
  return order;
}

/** Changes several orders at once; each one goes through the normal status rules. */
async function bulkStatus(ids, status, ctx = {}) {
  const list = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 100);
  if (!list.length) throw new AppError(400, 'مختارتش أي طلب.');
  if (!STATUSES.includes(status)) throw new AppError(400, 'حالة الطلب غير معروفة.');
  const results = { changed: 0, skipped: 0, failed: 0 };
  for (const id of list) {
    try {
      const out = await updateStatus(id, status, ctx);
      if (out.changed) results.changed += 1; else results.skipped += 1;
    } catch (err) {
      if (err instanceof AppError) results.failed += 1; else throw err;
    }
  }
  return results;
}

async function byNumber(orderNumber) {
  return (await dbGet('SELECT * FROM orders WHERE order_number = ?', [orderNumber])) || null;
}

/** Changing status is where stock comes back, or goes out again if a closed order is reopened. */
async function updateStatus(id, status, { adminId = null, ip = null, note = '' } = {}) {
  if (!STATUSES.includes(status)) throw new AppError(400, 'حالة الطلب غير معروفة.');
  return tx(async (t) => {
    const order = await t.get('SELECT * FROM orders WHERE id = ? FOR UPDATE', [id]);
    if (!order) throw new AppError(404, 'الطلب مش موجود.');
    if (order.status === status) return { changed: false, order };

    const wasClosed = CLOSED.includes(order.status);
    const nowClosed = CLOSED.includes(status);
    const items = await t.all('SELECT * FROM order_items WHERE order_id = ? ORDER BY variant_id', [id]);
    const readStock = async (variantId) => (await t.get('SELECT stock FROM product_variants WHERE id = ?', [variantId])).stock;

    if (!wasClosed && nowClosed) {
      for (const item of items) {
        if (!item.variant_id) continue;
        await t.run('UPDATE product_variants SET stock = stock + ? WHERE id = ?', [item.quantity, item.variant_id]);
        await t.run(`INSERT INTO inventory_movements
          (variant_id, order_id, delta, reason, note, stock_after, admin_id)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [item.variant_id, id, item.quantity, 'cancel', `إلغاء الطلب ${order.order_number}`, await readStock(item.variant_id), adminId]);
      }
    } else if (wasClosed && !nowClosed) {
      for (const item of items) {
        if (!item.variant_id) continue;
        const res = await t.run('UPDATE product_variants SET stock = stock - ? WHERE id = ? AND stock >= ?',
          [item.quantity, item.variant_id, item.quantity]);
        if (res.changes !== 1) {
          throw new AppError(409,
            `مش ممكن نرجّع الطلب لحالة نشطة: مخزون ${item.sku} مش كفاية (محتاج ${item.quantity}).`);
        }
        movement.run(item.variant_id, id, -item.quantity, 'order',
          `إعادة تنشيط الطلب ${order.order_number}`, readStock.get(item.variant_id).stock, adminId);
      }
    }

    let paymentStatus = order.payment_status;
    if (status === 'delivered' && order.payment_method === 'cod' && paymentStatus === 'unpaid') {
      paymentStatus = 'paid';
    }
    // A transfer only counts as paid when an admin confirms the money arrived.
    if (status === 'confirmed' && order.payment_method !== 'cod' && paymentStatus === 'unpaid') {
      paymentStatus = 'paid';
    }
    if (nowClosed && paymentStatus === 'paid' && order.payment_method === 'cod') paymentStatus = 'refunded';

    const now = new Date().toISOString();
    const confirmTransfer = status === 'confirmed' && order.payment_method !== 'cod';
    await t.run(`UPDATE orders SET status = ?, payment_status = ?, updated_at = ?, status_changed_at = ?,
        payment_confirmed_at = CASE WHEN ? = 1 THEN ? ELSE payment_confirmed_at END,
        payment_confirmed_by = CASE WHEN ? = 1 THEN ? ELSE payment_confirmed_by END
      WHERE id = ?`, [status, paymentStatus, now, now, confirmTransfer ? 1 : 0, now,
      confirmTransfer ? 1 : 0, adminId, id]);

    if (note) {
      await t.run('INSERT INTO order_notes (order_id, admin_id, body) VALUES (?, ?, ?)', [id, adminId, note]);
    }
    await log({ client: t, actorType: 'admin', actorId: adminId, action: 'order.status', entity: 'order', entityId: id,
      meta: { from: order.status, to: status, orderNumber: order.order_number }, ip });
    return { changed: true, from: order.status, to: status, order: { ...order, status } };
  });
}

async function setTracking(id, trackingNumber, { adminId, ip }) {
  const clean = String(trackingNumber || '').trim().slice(0, 60);
  if (!(await dbGet('SELECT id FROM orders WHERE id = ?', [id]))) throw new AppError(404, 'الطلب مش موجود.');
  await run('UPDATE orders SET tracking_number = ?, updated_at = ? WHERE id = ?',
    [clean || null, new Date().toISOString(), id]);
  await log({ actorType: 'admin', actorId: adminId, action: 'order.tracking', entity: 'order', entityId: id,
    meta: { trackingNumber: clean }, ip });
  return { ok: true };
}

async function addNote(id, body, { adminId, ip }) {
  const clean = String(body || '').trim();
  if (clean.length < 2) throw new AppError(400, 'الملاحظة قصيرة جداً.');
  if (clean.length > 1000) throw new AppError(400, 'الملاحظة طويلة أوي.');
  if (!(await dbGet('SELECT id FROM orders WHERE id = ?', [id]))) throw new AppError(404, 'الطلب مش موجود.');
  await run('INSERT INTO order_notes (order_id, admin_id, body) VALUES (?, ?, ?)', [id, adminId, clean]);
  await log({ actorType: 'admin', actorId: adminId, action: 'order.note', entity: 'order', entityId: id, ip });
  return { ok: true };
}

module.exports = { bulkStatus, list, get, byNumber, updateStatus, setTracking, addNote, STATUSES };
