'use strict';
const { get } = require('../db');
const { formatMoney } = require('../lib/money');

function eligibleSubtotal(coupon, items) {
  if (coupon.applies_to === 'all') return items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
  if (coupon.applies_to === 'category') {
    return items.filter((i) => i.category_id === coupon.target_id)
      .reduce((s, i) => s + i.unit_price * i.quantity, 0);
  }
  if (coupon.applies_to === 'product') {
    return items.filter((i) => i.product_id === coupon.target_id)
      .reduce((s, i) => s + i.unit_price * i.quantity, 0);
  }
  return 0;
}

/** Returns { ok, coupon, discount } or { ok:false, error } with an Arabic message. */
async function validateCoupon(code, items) {
  const clean = String(code || '').trim();
  if (!clean) return { ok: false, error: 'اكتب كود الخصم الأول.' };
  // Postgres has no COLLATE NOCASE per column; ILIKE does the same job here.
  const coupon = await get('SELECT * FROM coupons WHERE code ILIKE ?', [clean]);
  if (!coupon) return { ok: false, error: 'الكود ده مش موجود.' };
  if (!coupon.is_active) return { ok: false, error: 'الكود ده مش شغال دلوقتي.' };
  const now = Date.now();
  if (coupon.starts_at && new Date(coupon.starts_at).getTime() > now) {
    return { ok: false, error: 'الكود لسه مش فعّال.' };
  }
  if (coupon.ends_at && new Date(coupon.ends_at).getTime() < now) {
    return { ok: false, error: 'الكود ده انتهت صلاحيته.' };
  }
  if (coupon.max_uses != null && coupon.used_count >= coupon.max_uses) {
    return { ok: false, error: 'الكود ده وصل للحد الأقصى من الاستخدام.' };
  }
  const subtotal = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
  if (subtotal < coupon.min_subtotal) {
    return { ok: false, error: `الكود ده يشتغل بعد ${formatMoney(coupon.min_subtotal)}.` };
  }
  const eligible = eligibleSubtotal(coupon, items);
  if (eligible <= 0) {
    return { ok: false, error: 'الكود ده مش بينطبق على المنتجات اللي في السلة.' };
  }
  const discount = coupon.type === 'percent'
    ? Math.round((eligible * coupon.value) / 100)
    : Math.min(coupon.value, eligible);
  return { ok: true, coupon, discount: Math.max(0, discount) };
}

module.exports = { validateCoupon, eligibleSubtotal };
