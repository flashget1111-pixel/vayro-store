'use strict';
const { all, get } = require('../db');

const LIVE = "status NOT IN ('cancelled', 'rejected')";

async function dashboard({ days = 14 } = {}) {
  const totals = await get(`SELECT
      COALESCE(SUM(grand_total), 0) AS revenue,
      COUNT(*) AS orders,
      COALESCE(AVG(grand_total), 0) AS aov
    FROM orders WHERE ${LIVE}`);
  const delivered = await get(`SELECT COALESCE(SUM(grand_total), 0) AS revenue, COUNT(*) AS orders
    FROM orders WHERE status = 'delivered'`);
  const byStatus = await all('SELECT status, COUNT(*) AS count FROM orders GROUP BY status');
  const customers = Number((await get('SELECT COUNT(*) AS c FROM customers')).c);
  const products = Number((await get("SELECT COUNT(*) AS c FROM products WHERE status = 'active'")).c);
  const pending = Number((await get("SELECT COUNT(*) AS c FROM orders WHERE status IN ('pending','confirmed')")).c);
  const preparing = Number((await get("SELECT COUNT(*) AS c FROM orders WHERE status = 'processing'")).c);
  const lowStock = Number((await get(`SELECT COUNT(*) AS c FROM product_variants
    WHERE is_active = 1 AND stock <= COALESCE(low_stock_threshold, 3)`)).c);

  // One query for the whole day series: Postgres can generate the days itself.
  const series = await all(`SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
      COALESCE(SUM(CASE WHEN o.status NOT IN ('cancelled','rejected') THEN o.grand_total END), 0) AS revenue,
      COUNT(CASE WHEN o.status NOT IN ('cancelled','rejected') THEN 1 END) AS orders
    FROM generate_series((now() AT TIME ZONE 'utc')::date - (? || ' days')::interval,
                         (now() AT TIME ZONE 'utc')::date, '1 day') AS d(day)
    LEFT JOIN orders o ON left(o.placed_at, 10) = to_char(d.day, 'YYYY-MM-DD')
    GROUP BY d.day ORDER BY d.day`, [days - 1]);

  const topProducts = await all(`SELECT p.id, p.name, p.slug,
      SUM(oi.quantity) AS units, SUM(oi.line_total) AS revenue
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id AND o.status NOT IN ('cancelled','rejected')
    JOIN products p ON p.id = oi.product_id
    GROUP BY p.id ORDER BY units DESC LIMIT 5`);

  const recentOrders = await all(`SELECT id, order_number, customer_name, status, grand_total, placed_at
    FROM orders ORDER BY placed_at DESC, id DESC LIMIT 6`);

  const stockValue = Number((await get(`SELECT COALESCE(SUM(v.stock * COALESCE(v.price_override, p.sale_price, p.base_price)), 0) AS v
    FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.is_active = 1`)).v);

  return { totals, delivered, byStatus, customers, products, pending, preparing, lowStock, series, topProducts, recentOrders, stockValue };
}

async function monthly() {
  return all(`SELECT left(placed_at, 7) AS month,
      COALESCE(SUM(grand_total), 0) AS revenue, COUNT(*) AS orders
    FROM orders WHERE ${LIVE} GROUP BY month ORDER BY month DESC LIMIT 12`);
}

module.exports = { dashboard, monthly };
