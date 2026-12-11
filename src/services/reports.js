'use strict';
/** Reports for the admin panel: sales, products, stock, customers, orders. */
const { db } = require('../db');

const CLOSED = ['cancelled', 'rejected'];

function range(from, to) {
  const start = from || '1970-01-01';
  const end = to || '2999-12-31';
  return { start: `${start}T00:00:00.000Z`, end: `${end}T23:59:59.999Z` };
}

function summary(from, to) {
  const { start, end } = range(from, to);
  const row = db.prepare(`SELECT
      COUNT(*) AS orders,
      COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','rejected') THEN grand_total ELSE 0 END), 0) AS revenue,
      COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','rejected') THEN 1 ELSE 0 END), 0) AS live_orders,
      COALESCE(SUM(CASE WHEN status IN ('cancelled','rejected') THEN 1 ELSE 0 END), 0) AS closed_orders
    FROM orders WHERE placed_at BETWEEN ? AND ?`).get(start, end);
  row.average = row.live_orders ? Math.round(row.revenue / row.live_orders) : 0;
  const customers = db.prepare(`SELECT COUNT(DISTINCT phone) AS c FROM orders WHERE placed_at BETWEEN ? AND ?`).get(start, end).c;
  row.customers = customers;
  return row;
}

function salesByDay(from, to) {
  const { start, end } = range(from, to);
  return db.prepare(`SELECT substr(placed_at, 1, 10) AS day,
      COUNT(*) AS orders,
      COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','rejected') THEN grand_total ELSE 0 END), 0) AS revenue
    FROM orders WHERE placed_at BETWEEN ? AND ?
    GROUP BY day ORDER BY day DESC`).all(start, end);
}

function topProducts(from, to, limit = 20) {
  const { start, end } = range(from, to);
  return db.prepare(`SELECT p.name, p.sku,
      SUM(i.quantity) AS units,
      SUM(i.quantity * i.unit_price) AS revenue
    FROM order_items i
    JOIN orders o ON o.id = i.order_id
    LEFT JOIN products p ON p.id = i.product_id
    WHERE o.placed_at BETWEEN ? AND ? AND o.status NOT IN ('cancelled','rejected')
    GROUP BY i.product_id ORDER BY units DESC LIMIT ?`).all(start, end, limit);
}

function stock() {
  return db.prepare(`SELECT p.name, p.sku, c.name AS color, s.label AS size, v.stock, v.sku AS variant_sku
    FROM product_variants v
    JOIN products p ON p.id = v.product_id
    JOIN colors c ON c.id = v.color_id
    JOIN sizes s ON s.id = v.size_id
    ORDER BY p.name, c.name, s.sort_order`).all();
}

function customers(from, to, limit = 200) {
  const { start, end } = range(from, to);
  return db.prepare(`SELECT phone, MAX(customer_name) AS name, COUNT(*) AS orders,
      COALESCE(SUM(CASE WHEN status NOT IN ('cancelled','rejected') THEN grand_total ELSE 0 END), 0) AS spent,
      MAX(placed_at) AS last_order
    FROM orders WHERE placed_at BETWEEN ? AND ?
    GROUP BY phone ORDER BY spent DESC LIMIT ?`).all(start, end, limit);
}

function ordersReport(from, to, limit = 500) {
  const { start, end } = range(from, to);
  return db.prepare(`SELECT order_number, placed_at, customer_name, phone, governorate, payment_method,
      payment_status, status, grand_total FROM orders WHERE placed_at BETWEEN ? AND ?
    ORDER BY placed_at DESC LIMIT ?`).all(start, end, limit);
}

/** CSV that Excel opens with Arabic intact: UTF-8 BOM, quoted fields, CRLF line ends. */
function toCsv(columns, rows) {
  const escape = (value) => {
    const text = value === null || value === undefined ? '' : String(value);
    return `"${text.replace(/"/g, '""')}"`;
  };
  const lines = [columns.map((c) => escape(c.label)).join(',')];
  for (const row of rows) lines.push(columns.map((c) => escape(typeof c.value === 'function' ? c.value(row) : row[c.key])).join(','));
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

module.exports = { summary, salesByDay, topProducts, stock, customers, ordersReport, toCsv, range };
