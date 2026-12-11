'use strict';
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const renderLimit = (message) => (req, res) => {
  res.status(429);
  if (req.path.startsWith('/api') || req.xhr || req.accepts(['html', 'json']) === 'json') {
    return res.json({ error: message });
  }
  res.render('pages/error', {
    title: 'محاولات كتير',
    status: 429,
    message,
    hint: 'استنى شوية وجرب تاني.',
  });
};

/** Login: keyed by IP + submitted email, so one attacker cannot lock out an office. */
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}:${String(req.body?.email || '').toLowerCase()}`,
  handler: renderLimit('محاولات دخول كتير. استنى ربع ساعة وجرب تاني.'),
});

/** Placing orders: a few per IP per window is plenty for a household or office. */
const checkoutLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 25,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: renderLimit('بعتنالنا طلبات كتير من نفس الجهاز. استنى شوية وجرب تاني.'),
});

/** Second-factor codes: failures per IP. */
const twofaLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  handler: renderLimit('محاولات كتير للكود. استنى ربع ساعة وجرب تاني.'),
});

/** Cart edits: generous for humans, stops scripted hammering. */
const cartLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 150,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: renderLimit('بعتنالنا عمليات كتير على السلة. استنى شوية وجرب تاني.'),
});

/** Coupon code guessing. */
const couponLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: renderLimit('محاولات كتير لكود الخصم. استنى شوية.'),
});

/** Admin write actions. */
const adminWriteLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 200,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: renderLimit('عمليات كتير في وقت قصير. استنى شوية.'),
});

/** Order tracking: failed lookups per IP, and failed lookups per order number (stops distributed phone guessing). */
const trackIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  handler: renderLimit('محاولات كتير لتتبع الطلب. استنى ربع ساعة وجرب تاني.'),
});
const trackOrderLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `order:${String(req.body?.order_number || '').trim().toUpperCase().slice(0, 20)}`,
  handler: renderLimit('محاولات كتير لتتبع الطلب. استنى ربع ساعة وجرب تاني.'),
});

/** Coarse per-IP ceiling for everything, so session/row creation cannot be spammed cheaply. */
const globalLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 600,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => req.path.startsWith('/static/'),
  handler: renderLimit('طلبات كتير أوي. استنى شوية.'),
});

module.exports = { loginLimiter, checkoutLimiter, adminWriteLimiter, twofaLimiter, cartLimiter, couponLimiter, trackIpLimiter, trackOrderLimiter, globalLimiter };
