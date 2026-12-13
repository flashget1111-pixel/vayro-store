'use strict';
const crypto = require('crypto');
const config = require('../config');
const { all } = require('../db');
const { cached } = require('./request-cache');
const { countItems } = require('../services/cart');
const helpers = require('./view-helpers');

/** Per-request session cart, flash messages and template locals. */
async function context(req, res, next) {
  if (!req.session.cartId) req.session.cartId = crypto.randomUUID();
  req.flash = (type, message) => {
    req.session.flash = req.session.flash || [];
    req.session.flash.push({ type, message });
  };
  const flash = req.session.flash || [];
  req.session.flash = [];

  let site = {};
  try { site = await cached('settings', 30_000, () => require('../services/settings').all()); } catch { site = {}; }
  res.locals.brand = {
    name: site.brand_name || config.brand.name,
    nameAr: config.brand.nameAr,
    tagline: site.brand_tagline || config.brand.tagline,
  };
  res.locals.site = site;
  res.locals.previewBanner = config.previewBanner;
  res.locals.currency = config.currency;
  res.locals.fmt = helpers.formatMoney;
  res.locals.fmtDate = helpers.formatDate;
  res.locals.relativeTime = helpers.relativeTime;
  res.locals.multiline = helpers.multiline;
  res.locals.statusMeta = helpers.statusMeta;
  res.locals.paymentLabel = helpers.paymentLabel;
  res.locals.paymentMethodLabel = helpers.paymentMethodLabel;
  res.locals.ORDER_STATUS = helpers.ORDER_STATUS;
  res.locals.percentOff = helpers.percentOff;
  res.locals.flash = flash;
  // No cart id yet means an empty cart: do not spend a round trip finding that out.
  res.locals.cartCount = req.session.cartId ? await countItems(req.session.cartId) : 0;
  res.locals.assetVersion = config.assetVersion;
  res.locals.currentPath = req.path;
  res.locals.year = new Date().getFullYear();
  res.locals.admin = req.session.admin || null;
  res.locals.freeShippingOver = config.commerce.freeShippingOver;
  res.locals.query = req.query || {};
  try {
    res.locals.navCategories = await cached('navCategories', 30_000, () => all(
      'SELECT slug, name FROM categories WHERE is_active = 1 ORDER BY sort_order'));
  } catch { res.locals.navCategories = []; }
  next();
}

/** Minimal template locals for pages rendered before (or without) the normal context middleware, e.g. body-parser errors. */
function fallbackLocals(req, res) {
  const defaults = {
    brand: config.brand, currency: config.currency, fmt: helpers.formatMoney, fmtDate: helpers.formatDate,
    relativeTime: helpers.relativeTime, multiline: helpers.multiline, statusMeta: helpers.statusMeta,
    paymentLabel: helpers.paymentLabel, paymentMethodLabel: helpers.paymentMethodLabel,
    ORDER_STATUS: helpers.ORDER_STATUS, percentOff: helpers.percentOff, flash: [], cartCount: 0,
    currentPath: req.path, year: new Date().getFullYear(), admin: null,
    freeShippingOver: config.commerce.freeShippingOver, query: {}, navCategories: [], csrfToken: '',
    assetVersion: config.assetVersion,
  };
  for (const [k, v] of Object.entries(defaults)) if (res.locals[k] === undefined) res.locals[k] = v;
}

function requireAdmin(req, res, next) {
  if (!req.session.admin) {
    req.session.returnTo = req.originalUrl;
    req.flash('error', 'لازم تسجل دخول الأول.');
    return res.redirect('/admin/login');
  }
  res.locals.admin = req.session.admin;
  next();
}

/** Only a customer with this order in their own session may open its confirmation page. */
function canViewOrder(req, orderNumber) {
  return Boolean(req.session.orders && req.session.orders.includes(orderNumber));
}

module.exports = { context, requireAdmin, canViewOrder, fallbackLocals };
