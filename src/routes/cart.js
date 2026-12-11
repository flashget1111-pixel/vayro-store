'use strict';
const express = require('express');
const cartService = require('../services/cart');
const { cartLimiter, couponLimiter } = require('../lib/rate-limit');
const { AppError } = require('../lib/errors');

const router = express.Router();

function wantsJson(req) {
  return req.xhr || req.accepts(['html', 'json']) === 'json';
}

function respond(req, res, payload, redirectTo = '/cart') {
  const cart = cartService.getCart(req.session.cartId);
  if (wantsJson(req)) {
    return res.json({
      ok: true,
      count: cart.count,
      subtotal: cart.subtotal,
      discount: cart.discount,
      total: cart.total,
      ...payload,
    });
  }
  if (payload.message) req.flash('success', payload.message);
  res.redirect(redirectTo);
}

function backTo(req) {
  const ref = req.get('referer') || '/cart';
  try {
    const url = new URL(ref);
    const target = url.pathname + url.search;
    // Only same-site paths: never '//host' or '/\\host' (open redirect through a forged Referer).
    return /^\/(?![\/\\])/.test(target) ? target : '/cart';
  } catch { return '/cart'; }
}

router.get('/cart', (req, res) => {
  const cart = cartService.getCart(req.session.cartId);
  res.render('cart', { title: `السلة | ${res.locals.brand.name}`, cart });
});

router.post('/cart/add', cartLimiter, (req, res, next) => {
  try {
    const variantId = Number(req.body.variant_id);
    const quantity = req.body.quantity === undefined || req.body.quantity === '' ? 1 : Number(req.body.quantity);
    if (!variantId) throw new AppError(400, 'اختار المقاس واللون الأول.');
    const result = cartService.addItem(req.session.cartId, variantId, quantity);
    respond(req, res, { message: 'اتضاف للسلة.', quantity: result.quantity, stock: result.stock }, backTo(req));
  } catch (err) { next(err); }
});

router.post('/cart/update', cartLimiter, (req, res, next) => {
  try {
    const variantId = Number(req.body.variant_id);
    if (!variantId) throw new AppError(400, 'حاجة ناقصة في الطلب.');
    let quantity = Number(req.body.quantity);
    if (req.body.step !== undefined) {
      // The +/- buttons send a step relative to what the server holds, never an absolute number from the page.
      const step = Number(req.body.step);
      if (step !== 1 && step !== -1) throw new AppError(400, 'الكمية غير صحيحة.');
      quantity = cartService.currentQuantity(req.session.cartId, variantId) + step;
    }
    const result = cartService.setQuantity(req.session.cartId, variantId, quantity);
    respond(req, res, { quantity: result.quantity });
  } catch (err) { next(err); }
});

router.post('/cart/remove', cartLimiter, (req, res, next) => {
  try {
    const variantId = Number(req.body.variant_id);
    if (!variantId) throw new AppError(400, 'حاجة ناقصة في الطلب.');
    cartService.removeItem(req.session.cartId, variantId);
    respond(req, res, { removed: true, message: 'اتشال من السلة.' });
  } catch (err) { next(err); }
});

router.post('/cart/coupon', couponLimiter, (req, res, next) => {
  try {
    const result = cartService.applyCoupon(req.session.cartId, req.body.code);
    if (!result.ok) {
      if (wantsJson(req)) return res.status(400).json({ ok: false, error: result.error });
      req.flash('error', result.error);
      return res.redirect('/cart');
    }
    respond(req, res, { message: `الكود اتطبق: خصم ${(result.discount / 100).toFixed(0)} ج.م` });
  } catch (err) { next(err); }
});

router.post('/cart/coupon/remove', (req, res) => {
  cartService.removeCoupon(req.session.cartId);
  if (wantsJson(req)) return res.json({ ok: true });
  req.flash('success', 'الكود اتشال.');
  res.redirect('/cart');
});

module.exports = router;
