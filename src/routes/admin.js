'use strict';
const express = require('express');
const config = require('../config');
const { db } = require('../db');
const auth = require('../services/auth');
const stats = require('../services/stats');
const orders = require('../services/orders');
const inventory = require('../services/inventory');
const settingsService = require('../services/settings');
const audit = require('../services/audit');
const { requireAdmin } = require('../lib/middleware');
const totp = require('../lib/totp');
const twofa = require('../services/twofa');
const { loginLimiter, twofaLimiter, adminWriteLimiter } = require('../lib/rate-limit');
const { AppError } = require('../lib/errors');
const { toPiasters, formatMoney } = require('../lib/money');

const router = express.Router();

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

function completeLogin(req, res, next, adminId, returnTo, extra = {}) {
  const row = db.prepare('SELECT id, name, email, role FROM admins WHERE id = ?').get(adminId);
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

router.post('/login', loginLimiter, (req, res, next) => {
  try {
    const result = auth.authenticate(req.body.email, req.body.password, { ip: req.ip });
    if (!result.ok) {
      return res.status(401).render('admin/login', {
        title: 'دخول الإدارة', error: result.error, email: String(req.body.email || ''),
      });
    }
    const returnTo = req.session.returnTo || '/admin';
    const enrolled = twofa.isEnrolled(result.admin.id);
    req.session.regenerate((err) => {
      if (err) return next(err);
      // Password alone gives no admin session: only a pending step that the 2FA routes can read.
      req.session.pending2fa = {
        adminId: result.admin.id, mode: enrolled ? 'verify' : 'enroll', attempts: 0, returnTo,
        exp: Date.now() + PENDING_MINUTES * 60 * 1000,
      };
      res.redirect(enrolled ? '/admin/2fa' : '/admin/2fa/setup');
    });
  } catch (err) { next(err); }
});

router.get('/2fa', (req, res) => {
  if (!pending(req, 'verify')) return res.redirect('/admin/login');
  res.render('admin/2fa', { title: 'التحقق بخطوتين', error: null });
});

router.post('/2fa', twofaLimiter, (req, res, next) => {
  const p = pending(req, 'verify');
  if (!p) return res.redirect('/admin/login');
  try {
    const result = twofa.verifyLogin(p.adminId, req.body.code, { ip: req.ip });
    if (result.ok) return completeLogin(req, res, next, p.adminId, p.returnTo, { recoveryLeft: result.method === 'recovery' ? result.recoveryLeft : null });
    p.attempts += 1;
    if (result.locked || p.attempts >= MAX_PENDING_ATTEMPTS) {
      req.session.pending2fa = null;
      req.flash('error', result.locked ? 'الحساب مقفول مؤقتاً بسبب محاولات كتير. جرب بعد ربع ساعة.' : 'محاولات كتير. ابدأ من تسجيل الدخول تاني.');
      return res.redirect('/admin/login');
    }
    res.status(401).render('admin/2fa', { title: 'التحقق بخطوتين', error: 'الكود غلط أو استُخدم قبل كده.' });
  } catch (err) { next(err); }
});

router.get('/2fa/setup', async (req, res, next) => {
  const p = pending(req, 'enroll');
  if (!p) return res.redirect('/admin/login');
  try {
    if (!p.secret) p.secret = totp.generateSecret();
    const admin = db.prepare('SELECT email FROM admins WHERE id = ?').get(p.adminId);
    res.render('admin/2fa-setup', { title: 'تفعيل التحقق بخطوتين', error: null, view: await twofa.enrollmentView(admin, p.secret) });
  } catch (err) { next(err); }
});

router.post('/2fa/setup', twofaLimiter, async (req, res, next) => {
  const p = pending(req, 'enroll');
  if (!p || !p.secret) return res.redirect('/admin/login');
  try {
    if (twofa.isLocked(p.adminId)) {
      req.session.pending2fa = null;
      req.flash('error', 'الحساب مقفول مؤقتاً. جرب بعد ربع ساعة.');
      return res.redirect('/admin/login');
    }
    const result = twofa.confirmEnrollment(p.adminId, p.secret, req.body.code, { ip: req.ip });
    if (!result.ok) {
      p.attempts += 1;
      if (p.attempts >= MAX_PENDING_ATTEMPTS) {
        req.session.pending2fa = null;
        req.flash('error', 'محاولات كتير. ابدأ من تسجيل الدخول تاني.');
        return res.redirect('/admin/login');
      }
      const admin = db.prepare('SELECT email FROM admins WHERE id = ?').get(p.adminId);
      return res.status(401).render('admin/2fa-setup', {
        title: 'تفعيل التحقق بخطوتين', error: 'الكود غلط. اتأكد من ساعة الموبايل وجرب الكود الحالي.',
        view: await twofa.enrollmentView(admin, p.secret),
      });
    }
    completeLogin(req, res, next, p.adminId, p.returnTo, {
      render: (r) => r.render('admin/recovery-codes', { title: 'أكواد الاسترداد', codes: result.codes, first: true }),
    });
  } catch (err) { next(err); }
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/admin/login'));
});

router.use(requireAdmin);

/* product CRUD lives in its own router, mounted after the auth guard */
router.use('/', require('./admin-products'));

/* ------------------------------------------------------------ security */

router.get('/security', (req, res) => {
  res.render('admin/security', {
    title: 'الأمان', active: 'security', recoveryLeft: twofa.recoveryLeft(req.session.admin.id), codes: null, error: null,
  });
});

router.post('/security/recovery-codes', twofaLimiter, (req, res) => {
  const result = twofa.regenerateRecoveryCodes(req.session.admin.id, req.body.code, { ip: req.ip });
  if (!result.ok) {
    return res.status(401).render('admin/security', {
      title: 'الأمان', active: 'security', recoveryLeft: twofa.recoveryLeft(req.session.admin.id), codes: null,
      error: result.locked ? 'الحساب مقفول مؤقتاً. جرب بعد ربع ساعة.' : 'الكود غلط أو استُخدم قبل كده.',
    });
  }
  res.render('admin/recovery-codes', { title: 'أكواد الاسترداد', codes: result.codes, first: false });
});

/* ----------------------------------------------------------- dashboard */

router.get('/', (req, res) => {
  res.render('admin/dashboard', {
    title: 'لوحة التحكم', active: 'dashboard',
    data: stats.dashboard(),
    monthly: stats.monthly(),
    lowStock: inventory.lowStock({ limit: 6 }),
    audit: audit.recent(8),
  });
});

/* -------------------------------------------------------------- orders */

router.get('/orders', (req, res) => {
  const result = orders.list({
    q: String(req.query.q || '').trim(),
    status: String(req.query.status || ''),
    page: Number(req.query.page) || 1,
  });
  res.render('admin/orders', {
    title: 'الطلبات', active: 'orders', result,
    q: req.query.q || '', status: req.query.status || '',
  });
});

router.get('/orders/:id', (req, res, next) => {
  const order = orders.get(Number(req.params.id));
  if (!order) return next();
  res.render('admin/order', { title: `طلب ${order.order_number}`, active: 'orders', order });
});

router.get('/orders/:id/proof', (req, res, next) => {
  const proof = db.prepare('SELECT transfer_proof FROM orders WHERE id = ?').get(Number(req.params.id))?.transfer_proof;
  if (!proof || !/^\d+-[a-f0-9]{16}\.(jpg|png|webp|avif)$/.test(proof)) return next();
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(proof, { root: config.privateProofsDir, cacheControl: false }, (err) => {
    if (err) next(err.status === 404 ? undefined : err);
  });
});

router.get('/orders/:id/invoice', (req, res, next) => {
  const order = orders.get(Number(req.params.id));
  if (!order) return next();
  res.render('admin/invoice', { layout: false, order, title: `فاتورة ${order.order_number}` });
});

router.post('/orders/:id/status', adminWriteLimiter, (req, res, next) => {
  try {
    const result = orders.updateStatus(Number(req.params.id), String(req.body.status), {
      adminId: req.session.admin.id, ip: req.ip, note: String(req.body.note || '').trim(),
    });
    req.flash('success', result.changed ? 'حالة الطلب اتغيرت.' : 'الحالة زي ما هي.');
    res.redirect(`/admin/orders/${req.params.id}`);
  } catch (err) {
    if (err instanceof AppError) {
      req.flash('error', err.message);
      return res.redirect(`/admin/orders/${req.params.id}`);
    }
    next(err);
  }
});

router.post('/orders/:id/tracking', adminWriteLimiter, (req, res, next) => {
  try {
    orders.setTracking(Number(req.params.id), req.body.tracking_number,
      { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', 'رقم التتبع اتحفظ.');
    res.redirect(`/admin/orders/${req.params.id}`);
  } catch (err) { next(err); }
});

router.post('/orders/:id/notes', adminWriteLimiter, (req, res, next) => {
  try {
    orders.addNote(Number(req.params.id), req.body.body,
      { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', 'الملاحظة اتضافت.');
    res.redirect(`/admin/orders/${req.params.id}`);
  } catch (err) {
    if (err instanceof AppError) {
      req.flash('error', err.message);
      return res.redirect(`/admin/orders/${req.params.id}`);
    }
    next(err);
  }
});

/* ----------------------------------------------------------- customers */

router.get('/customers', (req, res) => {
  const q = String(req.query.q || '').trim();
  const rows = db.prepare(`SELECT c.id, c.name, c.phone, c.email, c.created_at, c.is_blocked,
      COUNT(o.id) AS order_count,
      COALESCE(SUM(CASE WHEN o.status NOT IN ('cancelled','rejected') THEN o.grand_total END), 0) AS spent
    FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
    WHERE (? = '' OR c.name LIKE ? OR c.phone LIKE ?)
    GROUP BY c.id ORDER BY spent DESC, c.id DESC LIMIT 100`)
    .all(q, `%${q}%`, `%${q}%`);
  res.render('admin/customers', { title: 'العملاء', active: 'customers', rows, q });
});

/* ------------------------------------------------------------- coupons */

router.get('/coupons', (req, res) => {
  const rows = db.prepare('SELECT * FROM coupons ORDER BY id DESC').all();
  res.render('admin/coupons', { title: 'الكوبونات', active: 'coupons', rows, errors: {}, values: {} });
});

router.post('/coupons', adminWriteLimiter, (req, res, next) => {
  try {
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
        rows: db.prepare('SELECT * FROM coupons ORDER BY id DESC').all(), errors, values: req.body,
      });
    }
    db.prepare(`INSERT INTO coupons (code, type, value, min_subtotal, max_uses, ends_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(code, type, value, minSubtotal, maxUses, endsAt);
    audit.log({ actorType: 'admin', actorId: req.session.admin.id, action: 'coupon.create',
      entity: 'coupon', entityId: code, meta: { type, value }, ip: req.ip });
    req.flash('success', 'الكوبون اتضاف.');
    res.redirect('/admin/coupons');
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      req.flash('error', 'الكود ده موجود قبل كده.');
      return res.redirect('/admin/coupons');
    }
    next(err);
  }
});

router.post('/coupons/:id/toggle', adminWriteLimiter, (req, res) => {
  const coupon = db.prepare('SELECT * FROM coupons WHERE id = ?').get(Number(req.params.id));
  if (coupon) {
    db.prepare('UPDATE coupons SET is_active = ? WHERE id = ?').run(coupon.is_active ? 0 : 1, coupon.id);
    audit.log({ actorType: 'admin', actorId: req.session.admin.id, action: 'coupon.toggle',
      entity: 'coupon', entityId: coupon.id, meta: { active: !coupon.is_active }, ip: req.ip });
  }
  res.redirect('/admin/coupons');
});

/* ----------------------------------------------------------- inventory */

router.get('/inventory', (req, res) => {
  res.render('admin/inventory', {
    title: 'المخزون', active: 'inventory',
    lowStock: inventory.lowStock({ limit: 60 }),
    totals: db.prepare(`SELECT COUNT(*) AS variants,
        COALESCE(SUM(stock), 0) AS units,
        COALESCE(SUM(CASE WHEN stock = 0 THEN 1 ELSE 0 END), 0) AS out_of_stock
      FROM product_variants WHERE is_active = 1`).get(),
  });
});

router.post('/inventory/:variantId', adminWriteLimiter, (req, res, next) => {
  try {
    inventory.setStock(Number(req.params.variantId), Number(req.body.stock),
      { adminId: req.session.admin.id, ip: req.ip, note: String(req.body.note || '').trim() });
    req.flash('success', 'المخزون اتحدّث.');
    res.redirect('/admin/inventory');
  } catch (err) {
    if (err instanceof AppError) {
      req.flash('error', err.message);
      return res.redirect('/admin/inventory');
    }
    next(err);
  }
});

/* ------------------------------------------------------------- settings */

router.get('/settings', (req, res) => {
  const values = settingsService.get();
  res.render('admin/settings', {
    title: 'إعدادات الدفع', active: 'settings', values,
    availability: settingsService.availability(values),
    labels: settingsService.LABELS, errors: {},
  });
});

router.post('/settings', adminWriteLimiter, (req, res, next) => {
  try {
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
      const values = settingsService.get();
      return res.status(400).render('admin/settings', {
        title: 'إعدادات الدفع', active: 'settings', values,
        availability: settingsService.availability(values),
        labels: settingsService.LABELS, errors,
      });
    }
    const result = settingsService.update(req.body, { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', result.changed ? 'الإعدادات اتحفظت.' : 'مفيش تغيير.');
    res.redirect('/admin/settings');
  } catch (err) { next(err); }
});

/* --------------------------------------------------------------- audit */

router.get('/audit', (req, res) => {
  res.render('admin/audit', { title: 'سجل العمليات', active: 'audit', rows: audit.recent(100) });
});

module.exports = router;
