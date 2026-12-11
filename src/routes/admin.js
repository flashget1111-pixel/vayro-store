'use strict';
const express = require('express');
const config = require('../config');
const { all, get: dbGet, run } = require('../db');
const auth = require('../services/auth');
const stats = require('../services/stats');
const orders = require('../services/orders');
const inventory = require('../services/inventory');
const settingsService = require('../services/settings');
const audit = require('../services/audit');
const shipping = require('../services/shipping');
const categories = require('../services/categories');
const reports = require('../services/reports');
const { requireAdmin } = require('../lib/middleware');
const totp = require('../lib/totp');
const twofa = require('../services/twofa');
const { loginLimiter, twofaLimiter, adminWriteLimiter } = require('../lib/rate-limit');
const { AppError } = require('../lib/errors');
const { toPiasters } = require('../lib/money');
const { ah } = require('../lib/async-handler');

const router = express.Router();

const isUnique = (err) => err && (err.code === '23505' || /UNIQUE|duplicate key/i.test(String(err.message)));

/* ---------------------------------------------------------------- auth */

router.get('/login', (req, res) => {
  if (req.session.admin) return res.redirect('/admin');
  res.render('admin/login', { title: 'دخول الإدارة', error: null, email: '' });
});

const PENDING_MINUTES = 10;
const MAX_PENDING_ATTEMPTS = 5;

function pending(req, mode) {
  const p = req.session.pending2fa;
  if (!p || p.exp < Date.now() || (mode && p.mode !== mode)) return null;
  return p;
}

async function completeLogin(req, res, next, adminId, returnTo, extra = {}) {
  const row = await dbGet('SELECT id, name, email, role FROM admins WHERE id = ?', [adminId]);
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.admin = { id: row.id, name: row.name, email: row.email, role: row.role };
    if (extra.recoveryLeft != null) {
      req.flash('error', `دخلت بكود استرداد. باقي ${extra.recoveryLeft} أكواد. فكّر تعمل أكواد جديدة من صفحة الأمان.`);
    }
    if (extra.render) return extra.render(res);
    res.redirect(returnTo && returnTo.startsWith('/admin') && !returnTo.startsWith('//') ? returnTo : '/admin');
  });
}

router.post('/login', loginLimiter, ah(async (req, res) => {
  const result = await auth.authenticate(req.body.email, req.body.password, { ip: req.ip });
  if (!result.ok) {
    return res.status(401).render('admin/login', {
      title: 'دخول الإدارة', error: result.error, email: String(req.body.email || ''),
    });
  }
  const returnTo = req.session.returnTo || '/admin';
  const enrolled = await twofa.isEnrolled(result.admin.id);
  await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
  // Password alone gives no admin session: only a pending step that the 2FA routes can read.
  req.session.pending2fa = {
    adminId: result.admin.id, mode: enrolled ? 'verify' : 'enroll', attempts: 0, returnTo,
    exp: Date.now() + PENDING_MINUTES * 60 * 1000,
  };
  res.redirect(enrolled ? '/admin/2fa' : '/admin/2fa/setup');
}));

router.get('/2fa', (req, res) => {
  if (!pending(req, 'verify')) return res.redirect('/admin/login');
  res.render('admin/2fa', { title: 'التحقق بخطوتين', error: null });
});

router.post('/2fa', twofaLimiter, ah(async (req, res, next) => {
  const p = pending(req, 'verify');
  if (!p) return res.redirect('/admin/login');
  const result = await twofa.verifyLogin(p.adminId, req.body.code, { ip: req.ip });
  if (result.ok) {
    return completeLogin(req, res, next, p.adminId, p.returnTo,
      { recoveryLeft: result.method === 'recovery' ? result.recoveryLeft : null });
  }
  p.attempts += 1;
  if (result.locked || p.attempts >= MAX_PENDING_ATTEMPTS) {
    req.session.pending2fa = null;
    req.flash('error', result.locked ? 'الحساب مقفول مؤقتاً بسبب محاولات كتير. جرب بعد ربع ساعة.' : 'محاولات كتير. ابدأ من تسجيل الدخول تاني.');
    return res.redirect('/admin/login');
  }
  res.status(401).render('admin/2fa', { title: 'التحقق بخطوتين', error: 'الكود غلط أو استُخدم قبل كده.' });
}));

router.get('/2fa/setup', ah(async (req, res) => {
  const p = pending(req, 'enroll');
  if (!p) return res.redirect('/admin/login');
  if (!p.secret) p.secret = totp.generateSecret();
  const admin = await dbGet('SELECT email FROM admins WHERE id = ?', [p.adminId]);
  res.render('admin/2fa-setup', {
    title: 'تفعيل التحقق بخطوتين', error: null, view: await twofa.enrollmentView(admin, p.secret),
  });
}));

router.post('/2fa/setup', twofaLimiter, ah(async (req, res, next) => {
  const p = pending(req, 'enroll');
  if (!p || !p.secret) return res.redirect('/admin/login');
  if (await twofa.isLocked(p.adminId)) {
    req.session.pending2fa = null;
    req.flash('error', 'الحساب مقفول مؤقتاً. جرب بعد ربع ساعة.');
    return res.redirect('/admin/login');
  }
  const result = await twofa.confirmEnrollment(p.adminId, p.secret, req.body.code, { ip: req.ip });
  if (!result.ok) {
    p.attempts += 1;
    if (p.attempts >= MAX_PENDING_ATTEMPTS) {
      req.session.pending2fa = null;
      req.flash('error', 'محاولات كتير. ابدأ من تسجيل الدخول تاني.');
      return res.redirect('/admin/login');
    }
    const admin = await dbGet('SELECT email FROM admins WHERE id = ?', [p.adminId]);
    return res.status(401).render('admin/2fa-setup', {
      title: 'تفعيل التحقق بخطوتين', error: 'الكود غلط. اتأكد من ساعة الموبايل وجرب الكود الحالي.',
      view: await twofa.enrollmentView(admin, p.secret),
    });
  }
  await completeLogin(req, res, next, p.adminId, p.returnTo, {
    render: (r) => r.render('admin/recovery-codes', { title: 'أكواد الاسترداد', codes: result.codes, first: true }),
  });
}));

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/admin/login'));
});

router.use(requireAdmin);

/* product CRUD lives in its own router, mounted after the auth guard */
router.use('/', require('./admin-products'));

/* ------------------------------------------------------------ security */

router.get('/security', ah(async (req, res) => {
  res.render('admin/security', {
    title: 'الأمان', active: 'security', recoveryLeft: await twofa.recoveryLeft(req.session.admin.id),
    codes: null, error: null,
  });
}));

router.post('/security/recovery-codes', twofaLimiter, ah(async (req, res) => {
  const result = await twofa.regenerateRecoveryCodes(req.session.admin.id, req.body.code, { ip: req.ip });
  if (!result.ok) {
    return res.status(401).render('admin/security', {
      title: 'الأمان', active: 'security', recoveryLeft: await twofa.recoveryLeft(req.session.admin.id), codes: null,
      error: result.locked ? 'الحساب مقفول مؤقتاً. جرب بعد ربع ساعة.' : 'الكود غلط أو استُخدم قبل كده.',
    });
  }
  res.render('admin/recovery-codes', { title: 'أكواد الاسترداد', codes: result.codes, first: false });
}));

/* ----------------------------------------------------------- dashboard */

router.get('/', ah(async (req, res) => {
  const [data, monthly, lowStock, recentAudit] = await Promise.all([
    stats.dashboard(), stats.monthly(), inventory.lowStock({ limit: 6 }), audit.recent(8),
  ]);
  res.render('admin/dashboard', {
    title: 'لوحة التحكم', active: 'dashboard', data, monthly, lowStock, audit: recentAudit,
  });
}));

/* -------------------------------------------------------------- orders */

router.get('/orders', ah(async (req, res) => {
  const filters = {
    q: String(req.query.q || '').trim(),
    status: String(req.query.status || ''),
    payment: String(req.query.payment || ''),
    from: String(req.query.from || ''),
    to: String(req.query.to || ''),
  };
  const result = await orders.list({ ...filters, page: Number(req.query.page) || 1 });
  res.render('admin/orders', {
    title: 'الطلبات', active: 'orders', result, filters,
    q: filters.q, status: filters.status, payment: filters.payment, from: filters.from, to: filters.to,
  });
}));

router.post('/orders/bulk', adminWriteLimiter, ah(async (req, res) => {
  const raw = req.body.ids;
  const ids = (Array.isArray(raw) ? raw : String(raw || '').split(','))
    .map((value) => Number(String(value).trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
  try {
    const result = await orders.bulkStatus(ids, String(req.body.status || ''), {
      adminId: req.session.admin.id, ip: req.ip, note: 'تغيير جماعي',
    });
    req.flash('success', `اتغير ${result.changed} طلب${result.skipped ? `، ${result.skipped} زي ما هو` : ''}${result.failed ? `، ${result.failed} فشل` : ''}.`);
    res.redirect('/admin/orders');
  } catch (err) {
    if (err instanceof AppError) { req.flash('error', err.message); return res.redirect('/admin/orders'); }
    throw err;
  }
}));

router.get('/orders/:id', ah(async (req, res, next) => {
  const order = await orders.get(Number(req.params.id));
  if (!order) return next();
  res.render('admin/order', { title: `طلب ${order.order_number}`, active: 'orders', order });
}));

router.get('/orders/:id/proof', ah(async (req, res, next) => {
  const row = await dbGet('SELECT transfer_proof FROM orders WHERE id = ?', [Number(req.params.id)]);
  const proof = row ? row.transfer_proof : null;
  if (!proof || !/^\d+-[a-f0-9]{16}\.(jpg|png|webp|avif)$/.test(proof)) return next();
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(proof, { root: config.privateProofsDir, cacheControl: false }, (err) => {
    if (err) next(err.status === 404 ? undefined : err);
  });
}));

router.get('/orders/:id/invoice', ah(async (req, res, next) => {
  const order = await orders.get(Number(req.params.id));
  if (!order) return next();
  res.render('admin/invoice', { layout: false, order, title: `فاتورة ${order.order_number}` });
}));

router.post('/orders/:id/status', adminWriteLimiter, ah(async (req, res) => {
  try {
    const result = await orders.updateStatus(Number(req.params.id), String(req.body.status), {
      adminId: req.session.admin.id, ip: req.ip, note: String(req.body.note || '').trim(),
    });
    req.flash('success', result.changed ? 'حالة الطلب اتغيرت.' : 'الحالة زي ما هي.');
    res.redirect(`/admin/orders/${req.params.id}`);
  } catch (err) {
    if (err instanceof AppError) {
      req.flash('error', err.message);
      return res.redirect(`/admin/orders/${req.params.id}`);
    }
    throw err;
  }
}));

router.post('/orders/:id/tracking', adminWriteLimiter, ah(async (req, res) => {
  await orders.setTracking(Number(req.params.id), req.body.tracking_number,
    { adminId: req.session.admin.id, ip: req.ip });
  req.flash('success', 'رقم التتبع اتحفظ.');
  res.redirect(`/admin/orders/${req.params.id}`);
}));

router.post('/orders/:id/notes', adminWriteLimiter, ah(async (req, res) => {
  try {
    await orders.addNote(Number(req.params.id), req.body.body,
      { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', 'الملاحظة اتضافت.');
    res.redirect(`/admin/orders/${req.params.id}`);
  } catch (err) {
    if (err instanceof AppError) {
      req.flash('error', err.message);
      return res.redirect(`/admin/orders/${req.params.id}`);
    }
    throw err;
  }
}));

/* ----------------------------------------------------------- customers */

router.get('/customers', ah(async (req, res) => {
  const q = String(req.query.q || '').trim();
  const rows = await all(`SELECT c.id, c.name, c.phone, c.email, c.created_at, c.is_blocked,
      COUNT(o.id) AS order_count,
      COALESCE(SUM(CASE WHEN o.status NOT IN ('cancelled','rejected') THEN o.grand_total END), 0) AS spent
    FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
    WHERE (? = '' OR c.name ILIKE ? OR c.phone ILIKE ?)
    GROUP BY c.id, c.name, c.phone, c.email, c.created_at, c.is_blocked
    ORDER BY spent DESC, c.id DESC LIMIT 100`, [q, `%${q}%`, `%${q}%`]);
  res.render('admin/customers', { title: 'العملاء', active: 'customers', rows, q });
}));

/* ------------------------------------------------------------- coupons */

router.get('/coupons', ah(async (req, res) => {
  const rows = await all('SELECT * FROM coupons ORDER BY id DESC');
  res.render('admin/coupons', { title: 'الكوبونات', active: 'coupons', rows, errors: {}, values: {} });
}));

router.post('/coupons', adminWriteLimiter, ah(async (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase();
  const type = req.body.type === 'fixed' ? 'fixed' : 'percent';
  const rawValue = String(req.body.value || '');
  const value = type === 'percent' ? Number(rawValue) : toPiasters(rawValue);
  const minSubtotal = toPiasters(req.body.min_subtotal) || 0;
  const maxUses = req.body.max_uses ? Number(req.body.max_uses) : null;
  const endsAt = req.body.ends_at ? new Date(req.body.ends_at).toISOString() : null;
  const errors = {};
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) errors.code = 'الكود بحروف إنجليزي كبيرة وأرقام (٣ حروف على الأقل).';
  if (!value || value <= 0) errors.value = 'قيمة الخصم غير صحيحة.';
  if (type === 'percent' && value > 90) errors.value = 'نسبة الخصم كبيرة أوي (٩٠٪ كحد أقصى).';
  if (Object.keys(errors).length) {
    return res.status(400).render('admin/coupons', {
      title: 'الكوبونات', active: 'coupons',
      rows: await all('SELECT * FROM coupons ORDER BY id DESC'), errors, values: req.body,
    });
  }
  try {
    await run(`INSERT INTO coupons (code, type, value, min_subtotal, max_uses, ends_at)
      VALUES (?, ?, ?, ?, ?, ?)`, [code, type, value, minSubtotal, maxUses, endsAt]);
  } catch (err) {
    if (isUnique(err)) {
      req.flash('error', 'الكود ده موجود قبل كده.');
      return res.redirect('/admin/coupons');
    }
    throw err;
  }
  await audit.log({ actorType: 'admin', actorId: req.session.admin.id, action: 'coupon.create',
    entity: 'coupon', entityId: code, meta: { type, value }, ip: req.ip });
  req.flash('success', 'الكوبون اتضاف.');
  res.redirect('/admin/coupons');
}));

router.post('/coupons/:id/toggle', adminWriteLimiter, ah(async (req, res) => {
  const coupon = await dbGet('SELECT * FROM coupons WHERE id = ?', [Number(req.params.id)]);
  if (coupon) {
    await run('UPDATE coupons SET is_active = ? WHERE id = ?', [coupon.is_active ? 0 : 1, coupon.id]);
    await audit.log({ actorType: 'admin', actorId: req.session.admin.id, action: 'coupon.toggle',
      entity: 'coupon', entityId: coupon.id, meta: { active: !coupon.is_active }, ip: req.ip });
  }
  res.redirect('/admin/coupons');
}));

/* ----------------------------------------------------------- inventory */

router.get('/inventory', ah(async (req, res) => {
  const [lowStock, totals] = await Promise.all([
    inventory.lowStock({ limit: 60 }),
    dbGet(`SELECT COUNT(*) AS variants,
        COALESCE(SUM(stock), 0) AS units,
        COALESCE(SUM(CASE WHEN stock = 0 THEN 1 ELSE 0 END), 0) AS out_of_stock
      FROM product_variants WHERE is_active = 1`),
  ]);
  res.render('admin/inventory', { title: 'المخزون', active: 'inventory', lowStock, totals });
}));

router.post('/inventory/:variantId', adminWriteLimiter, ah(async (req, res) => {
  try {
    await inventory.setStock(Number(req.params.variantId), Number(req.body.stock),
      { adminId: req.session.admin.id, ip: req.ip, note: String(req.body.note || '').trim() });
    req.flash('success', 'المخزون اتحدّث.');
    res.redirect('/admin/inventory');
  } catch (err) {
    if (err instanceof AppError) {
      req.flash('error', err.message);
      return res.redirect('/admin/inventory');
    }
    throw err;
  }
}));

/* ------------------------------------------------------------- settings */

router.get('/settings', ah(async (req, res) => {
  const values = await settingsService.get();
  res.render('admin/settings', {
    title: 'إعدادات الدفع', active: 'settings', values,
    availability: settingsService.availability(values),
    labels: settingsService.LABELS, errors: {},
  });
}));

router.post('/settings', adminWriteLimiter, ah(async (req, res) => {
  const errors = {};
  const address = String(req.body.instapay_address || '').trim();
  if (address && !/^[\w.\-+]+@[\w.\-]+$/.test(address) && !/^\d{8,}$/.test(address)) {
    errors.instapay_address = 'اكتب عنوان إنستاباي صحيح (إيميل أو رقم موبايل).';
  }
  const walletNumber = String(req.body.wallet_number || '').trim();
  if (walletNumber && !/^\d{8,15}$/.test(walletNumber.replace(/\s|-/g, ''))) {
    errors.wallet_number = 'رقم المحفظة لازم يكون أرقام بس.';
  }
  if (Object.keys(errors).length) {
    const values = await settingsService.get();
    return res.status(400).render('admin/settings', {
      title: 'إعدادات الدفع', active: 'settings', values,
      availability: settingsService.availability(values),
      labels: settingsService.LABELS, errors,
    });
  }
  const result = await settingsService.update(req.body, { adminId: req.session.admin.id, ip: req.ip });
  req.flash('success', result.changed ? 'الإعدادات اتحفظت.' : 'مفيش تغيير.');
  res.redirect('/admin/settings');
}));

/* ------------------------------------------------------------- shipping */

router.get('/shipping', ah(async (req, res) => {
  res.render('admin/shipping', {
    title: 'الشحن', active: 'shipping', zones: await shipping.zones(), errors: {},
  });
}));

router.post('/shipping', adminWriteLimiter, ah(async (req, res) => {
  const rows = String(req.body.zone_ids || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => ({
      id,
      cost: req.body[`zone-${id}-cost`],
      free_over: req.body[`zone-${id}-free_over`],
      eta_min_days: req.body[`zone-${id}-eta_min_days`],
      eta_max_days: req.body[`zone-${id}-eta_max_days`],
    }));
  try {
    const result = await shipping.saveAll(rows, { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', result.changed ? 'أسعار الشحن اتحفظت.' : 'مفيش تغيير.');
    res.redirect('/admin/shipping');
  } catch (err) {
    if (err instanceof AppError) { req.flash('error', err.message); return res.redirect('/admin/shipping'); }
    throw err;
  }
}));

router.post('/shipping/add', adminWriteLimiter, ah(async (req, res) => {
  try {
    await shipping.addZone(req.body, { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', 'المحافظة اتضافت.');
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    req.flash('error', err.message);
  }
  res.redirect('/admin/shipping');
}));

router.post('/shipping/:id/delete', adminWriteLimiter, ah(async (req, res) => {
  try {
    await shipping.removeZone(Number(req.params.id), { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', 'المحافظة اتمسحت.');
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    req.flash('error', err.message);
  }
  res.redirect('/admin/shipping');
}));

/* ----------------------------------------------------------- site setup */

router.get('/site', ah(async (req, res) => {
  const [values, cats] = await Promise.all([settingsService.all(), categories.all()]);
  res.render('admin/site', {
    title: 'الموقع', active: 'site', values, categories: cats, errors: {},
  });
}));

router.post('/site', adminWriteLimiter, ah(async (req, res) => {
  const result = await settingsService.updateSite(req.body, { adminId: req.session.admin.id, ip: req.ip });
  req.flash('success', result.changed ? 'بيانات المتجر اتحفظت.' : 'مفيش تغيير.');
  res.redirect('/admin/site');
}));

router.post('/site/categories', adminWriteLimiter, ah(async (req, res) => {
  try {
    await categories.create(req.body, { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', 'التصنيف اتضاف.');
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    req.flash('error', err.message);
  }
  res.redirect('/admin/site');
}));

router.post('/site/categories/:id/toggle', adminWriteLimiter, ah(async (req, res) => {
  await categories.setActive(Number(req.params.id), req.body.is_active === '1',
    { adminId: req.session.admin.id, ip: req.ip });
  req.flash('success', 'حالة التصنيف اتغيرت.');
  res.redirect('/admin/site');
}));

router.post('/site/categories/:id/delete', adminWriteLimiter, ah(async (req, res) => {
  try {
    await categories.remove(Number(req.params.id), { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', 'التصنيف اتمسح.');
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    req.flash('error', err.message);
  }
  res.redirect('/admin/site');
}));

/* -------------------------------------------------------------- reports */

function reportRange(query) {
  const today = new Date().toISOString().slice(0, 10);
  const from = String(query.from || '').slice(0, 10) || today.slice(0, 8) + '01';
  const to = String(query.to || '').slice(0, 10) || today;
  return { from, to };
}

router.get('/reports', ah(async (req, res) => {
  const { from, to } = reportRange(req.query);
  const [summary, days, top] = await Promise.all([
    reports.summary(from, to), reports.salesByDay(from, to), reports.topProducts(from, to, 10),
  ]);
  res.render('admin/reports', {
    title: 'التقارير', active: 'reports', from, to,
    summary, days: days.slice(0, 31), top,
  });
}));

router.get('/reports/:type.csv', ah(async (req, res, next) => {
  const { from, to } = reportRange(req.query);
  const type = String(req.params.type);
  const money = (v) => (Number(v || 0) / 100).toFixed(2);
  let columns; let rows; let name;
  if (type === 'sales') {
    name = 'sales';
    columns = [
      { key: 'order_number', label: 'رقم الطلب' },
      { key: 'placed_at', label: 'التاريخ' },
      { key: 'customer_name', label: 'العميل' },
      { key: 'phone', label: 'الموبايل' },
      { key: 'governorate', label: 'المحافظة' },
      { key: 'payment_method', label: 'طريقة الدفع' },
      { key: 'status', label: 'الحالة' },
      { label: 'الإجمالي', value: (r) => money(r.grand_total) },
    ];
    rows = await reports.ordersReport(from, to, 2000);
  } else if (type === 'products') {
    name = 'products';
    columns = [
      { key: 'name', label: 'المنتج' },
      { key: 'sku', label: 'الكود' },
      { key: 'units', label: 'القطع المتباعة' },
      { label: 'الإيراد', value: (r) => money(r.revenue) },
    ];
    rows = await reports.topProducts(from, to, 500);
  } else if (type === 'stock') {
    name = 'stock';
    columns = [
      { key: 'name', label: 'المنتج' },
      { key: 'sku', label: 'كود المنتج' },
      { key: 'color', label: 'اللون' },
      { key: 'size', label: 'المقاس' },
      { key: 'variant_sku', label: 'كود المتغير' },
      { key: 'stock', label: 'المخزون' },
    ];
    rows = await reports.stock();
  } else if (type === 'customers') {
    name = 'customers';
    columns = [
      { key: 'name', label: 'العميل' },
      { key: 'phone', label: 'الموبايل' },
      { key: 'orders', label: 'عدد الطلبات' },
      { label: 'إجمالي الشراء', value: (r) => money(r.spent) },
      { key: 'last_order', label: 'آخر طلب' },
    ];
    rows = await reports.customers(from, to, 2000);
  } else {
    return next();
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="vayro-${name}-${from}-to-${to}.csv"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(reports.toCsv(columns, rows));
}));

/* --------------------------------------------------------------- audit */

router.get('/audit', ah(async (req, res) => {
  res.render('admin/audit', { title: 'سجل العمليات', active: 'audit', rows: await audit.recent(100) });
}));

module.exports = router;
