'use strict';
const { z } = require('zod');
const { tx } = require('../db');
const { AppError } = require('../lib/errors');
const { zoneFor, shippingCost } = require('./shipping');
const { validateCoupon } = require('./coupons');
const { log } = require('./audit');
const settings = require('./settings');
const { newOrderNumber } = require('../lib/order-number');

const checkoutSchema = z.object({
  name: z.string({ required_error: 'الاسم مطلوب' }).trim().min(3, 'اكتب الاسم بالكامل').max(80),
  phone: z.string().trim().regex(/^01[0125]\d{8}$/, 'رقم الموبايل لازم يكون مصري صحيح زي 01012345678'),
  governorate: z.string().trim().min(2, 'اختار المحافظة').max(40),
  city: z.string().trim().min(2, 'اكتب المدينة أو المنطقة').max(80),
  street: z.string().trim().min(5, 'اكتب العنوان بالتفصيل').max(200),
  building: z.string().trim().max(40).optional().default(''),
  notes: z.string().trim().max(500, 'الملاحظات طويلة أوي').optional().default(''),
  payment_method: z.enum(['cod', 'instapay', 'wallet'], {
    errorMap: () => ({ message: 'طريقة الدفع غير معروفة.' }),
  }),
  coupon_code: z.string().trim().max(30).optional().default(''),
  sender_name: z.string().trim().max(80).optional().default(''),
  sender_phone: z.string().trim().max(20).optional().default(''),
  payment_reference: z.string().trim().max(60).optional().default(''),
});

function fieldErrors(error) {
  const out = {};
  for (const issue of error.issues) {
    const key = issue.path[0] || 'form';
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

/**
 * Creates a real order and moves stock inside one Postgres transaction.
 *
 * Concurrency guard, in two layers: the variant rows are locked with SELECT ... FOR
 * UPDATE in a fixed id order (so two checkouts queue instead of deadlocking), and the
 * decrement itself is still conditional on `stock >= quantity`. Two shoppers racing
 * for the last piece cannot both win.
 */
async function placeOrder(cartId, input, { ip = null, proofPath = null } = {}) {
  const parsed = checkoutSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: fieldErrors(parsed.error) };
  const form = parsed.data;

  const currentSettings = await settings.get();
  const available = settings.availability(currentSettings);
  if (!available[form.payment_method]) {
    return { ok: false, errors: { payment_method: 'طريقة الدفع دي مش متاحة دلوقتي. اختار طريقة تانية.' } };
  }
  if (form.payment_method !== 'cod') {
    const errors = {};
    if (form.sender_name.length < 3) errors.sender_name = 'اكتب اسم اللي حوّل.';
    if (!/^\d{8,15}$/.test(form.sender_phone.replace(/[\s-]/g, ''))) {
      errors.sender_phone = 'اكتب رقم المحفظة أو الموبايل اللي حوّلت منه.';
    }
    if (Object.keys(errors).length) return { ok: false, errors };
  }

  const zone = await zoneFor(form.governorate);
  if (!zone) return { ok: false, errors: { governorate: 'المحافظة دي مش ضمن مناطق الشحن.' } };

  try {
    const result = await tx(async (t) => {
      const cart = await t.get('SELECT * FROM carts WHERE id = ?', [cartId]);
      if (!cart) throw new AppError(400, 'السلة فاضية.');

      const items = await t.all(`SELECT ci.quantity, ci.variant_id,
          v.stock, v.is_active, v.sku,
          p.id AS product_id, p.name, p.status, p.category_id,
          COALESCE(v.price_override, p.sale_price, p.base_price) AS unit_price,
          c.name AS color_name, s.code AS size_code
        FROM cart_items ci
        JOIN product_variants v ON v.id = ci.variant_id
        JOIN products p ON p.id = v.product_id
        JOIN colors c ON c.id = v.color_id
        JOIN sizes s ON s.id = v.size_id
        WHERE ci.cart_id = ?
        ORDER BY ci.variant_id`, [cartId]);
      if (!items.length) throw new AppError(400, 'السلة فاضية.');

      // Lock every variant this order touches, always in id order.
      for (const item of items) {
        await t.get('SELECT id FROM product_variants WHERE id = ? FOR UPDATE', [item.variant_id]);
      }

      for (const item of items) {
        if (item.status !== 'active' || !item.is_active) {
          throw new AppError(409, `«${item.name}» مش متاح دلوقتي. شيله من السلة وجرب تاني.`);
        }
        const res = await t.run(
          'UPDATE product_variants SET stock = stock - ? WHERE id = ? AND stock >= ? AND is_active = 1',
          [item.quantity, item.variant_id, item.quantity]);
        if (res.changes !== 1) {
          throw new AppError(409,
            `«${item.name}» (${item.color_name} / ${item.size_code}) خلص من المخزون. عدّل الكمية وجرب تاني.`);
        }
      }

      // One statement instead of select-then-insert, so two orders for the same
      // phone number at the same moment cannot create two customer rows.
      const customer = await t.get(`INSERT INTO customers (name, phone) VALUES (?, ?)
        ON CONFLICT (phone) DO UPDATE SET name = EXCLUDED.name
        RETURNING id, is_blocked`, [form.name, form.phone]);
      if (Number(customer.is_blocked) === 1) {
        throw new AppError(403, 'الحساب ده موقوف. كلم خدمة العملاء.');
      }
      const addressId = (await t.run(`INSERT INTO addresses
          (customer_id, label, governorate, city, street, building, is_default)
          VALUES (?, 'البيت', ?, ?, ?, ?, 1)`,
      [customer.id, form.governorate, form.city, form.street, form.building])).lastInsertRowid;

      const subtotal = items.reduce((sum, i) => sum + i.unit_price * i.quantity, 0);
      let discount = 0;
      let coupon = null;
      if (form.coupon_code) {
        const check = await validateCoupon(form.coupon_code, items);
        if (check.ok) { coupon = check.coupon; discount = check.discount; }
      }
      const shipping = shippingCost(zone, subtotal);
      const total = subtotal - discount + shipping;

      const isTransfer = form.payment_method !== 'cod';
      const orderStatus = isTransfer ? 'awaiting_transfer' : 'pending';
      const orderId = (await t.run(`INSERT INTO orders
          (order_number, customer_id, status, payment_method, payment_status, subtotal,
           discount_total, shipping_total, grand_total, coupon_id, coupon_code,
           customer_name, phone, governorate, city, street, building, notes,
           sender_name, sender_phone, payment_reference, transfer_proof,
           placed_at, updated_at, status_changed_at)
          VALUES (?, ?, ?, ?, 'unpaid', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ['TMP-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
          customer.id, orderStatus, form.payment_method, subtotal, discount, shipping, total,
          coupon ? coupon.id : null, coupon ? coupon.code : null,
          form.name, form.phone, form.governorate, form.city, form.street,
          form.building, form.notes,
          isTransfer ? form.sender_name : null, isTransfer ? form.sender_phone : null,
          isTransfer ? (form.payment_reference || null) : null, isTransfer ? proofPath : null,
          new Date().toISOString(), new Date().toISOString(), new Date().toISOString()])).lastInsertRowid;

      if (isTransfer) {
        await t.run('UPDATE orders SET transfer_destination = ? WHERE id = ?',
          [JSON.stringify(settings.destination(form.payment_method, currentSettings)), orderId]);
      }

      let orderNumber = newOrderNumber();
      while (await t.get('SELECT 1 FROM orders WHERE order_number = ?', [orderNumber])) orderNumber = newOrderNumber();
      await t.run('UPDATE orders SET order_number = ? WHERE id = ?', [orderNumber, orderId]);

      for (const item of items) {
        await t.run(`INSERT INTO order_items
            (order_id, product_id, variant_id, product_name, variant_label, sku, unit_price, quantity, line_total)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [orderId, item.product_id, item.variant_id, item.name,
          `${item.color_name} / ${item.size_code}`, item.sku,
          item.unit_price, item.quantity, item.unit_price * item.quantity]);
        const after = await t.get('SELECT stock FROM product_variants WHERE id = ?', [item.variant_id]);
        await t.run(`INSERT INTO inventory_movements
            (variant_id, order_id, delta, reason, note, stock_after)
            VALUES (?, ?, ?, 'order', ?, ?)`,
        [item.variant_id, orderId, -item.quantity, `طلب ${orderNumber}`, after.stock]);
      }

      if (coupon) {
        await t.run(`UPDATE coupons SET used_count = used_count + 1
          WHERE id = ? AND (max_uses IS NULL OR used_count < max_uses)`, [coupon.id]);
      }

      await t.run('DELETE FROM cart_items WHERE cart_id = ?', [cartId]);
      await t.run('UPDATE carts SET coupon_code = NULL, customer_id = ? WHERE id = ?', [customer.id, cartId]);

      await log({ client: t,
        actorType: 'customer', actorId: customer.id, action: 'order.placed',
        entity: 'order', entityId: orderId,
        meta: { orderNumber, total, items: items.length, paymentMethod: form.payment_method }, ip,
      });

      return { orderId, orderNumber, total, customerId: customer.id, addressId, status: orderStatus };
    });

    return { ok: true, ...result };
  } catch (err) {
    if (err instanceof AppError) return { ok: false, error: err.message };
    throw err;
  }
}

module.exports = { placeOrder, checkoutSchema };
