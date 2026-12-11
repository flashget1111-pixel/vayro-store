'use strict';
const express = require('express');
const multer = require('multer');
const cartService = require('../services/cart');
const { placeOrder } = require('../services/checkout');
const { zones } = require('../services/shipping');
const settings = require('../services/settings');
const { checkoutLimiter } = require('../lib/rate-limit');
const fs = require('node:fs');
const { uploadProof } = require('../lib/upload');
const config = require('../config');

const router = express.Router();

function discardProof(req) {
  if (req.file) fs.unlink(req.file.path, (err) => {
    if (err && err.code !== 'ENOENT') console.error('[proof] cleanup failed', err.code);
  });
}

function paymentContext() {
  const current = settings.get();
  return {
    methods: settings.availability(current),
    destinations: {
      instapay: settings.destination('instapay', current),
      wallet: settings.destination('wallet', current),
    },
  };
}

function renderCheckout(req, res, { errors = {}, values = {}, status = 200 } = {}) {
  const cart = cartService.getCart(req.session.cartId);
  res.status(status).render('checkout', {
    title: `إتمام الطلب | ${config.brand.name}`,
    cart,
    errors,
    values,
    zones: zones(),
    ...paymentContext(),
    defaults: {
      name: values.name || '',
      phone: values.phone || '',
      governorate: values.governorate || '',
      city: values.city || '',
      street: values.street || '',
      building: values.building || '',
      notes: values.notes || '',
      payment_method: values.payment_method || 'cod',
      sender_name: values.sender_name || '',
      sender_phone: values.sender_phone || '',
      payment_reference: values.payment_reference || '',
    },
  });
}

router.get('/checkout', (req, res) => {
  const cart = cartService.getCart(req.session.cartId);
  if (!cart.items.length) {
    req.flash('error', 'السلة فاضية. اختار حاجة الأول.');
    return res.redirect('/shop');
  }
  if (cart.hasIssues) {
    req.flash('error', 'في منتج في السلة مخزونه اتغيّر. راجع الكميات قبل الدفع.');
    return res.redirect('/cart');
  }
  renderCheckout(req, res);
});

router.post('/checkout', checkoutLimiter, (req, res, next) => {
  uploadProof(req, res, (uploadError) => {
    const cart = cartService.getCart(req.session.cartId);
    if (!cart.items.length) {
      discardProof(req);
      req.flash('error', 'السلة فاضية.');
      return res.redirect('/shop');
    }
    if (uploadError) {
      discardProof(req);
      const message = uploadError instanceof multer.MulterError
        ? (uploadError.code === 'LIMIT_FILE_SIZE' ? 'صورة التحويل كبيرة أوي. الحد ٤ ميجا.' : 'مشكلة في رفع الصورة.')
        : uploadError.message;
      return renderCheckout(req, res, { errors: { proof: message }, values: req.body, status: 400 });
    }
    try {
      let proofPath = null;
      if (req.file && req.body.payment_method !== 'cod') {
        proofPath = req.file.filename;
      } else {
        discardProof(req);
      }
      const result = placeOrder(req.session.cartId, req.body, { ip: req.ip, proofPath });
      if (!result.ok) {
        if (proofPath) discardProof(req);
        if (result.errors) return renderCheckout(req, res, { errors: result.errors, values: req.body, status: 400 });
        return renderCheckout(req, res, { errors: { form: result.error }, values: req.body, status: 409 });
      }
      req.session.orders = [...new Set([...(req.session.orders || []), result.orderNumber])];
      res.redirect(`/order/${result.orderNumber}?placed=1`);
    } catch (err) { discardProof(req); next(err); }
  });
});

module.exports = router;
