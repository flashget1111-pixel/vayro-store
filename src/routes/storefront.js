'use strict';
const express = require('express');
const catalog = require('../services/catalog');
const orders = require('../services/orders');
const { toPiasters } = require('../lib/money');
const { pages } = require('../content/pages');
const crypto = require('crypto');
const { canViewOrder } = require('../lib/middleware');
const { trackIpLimiter, trackOrderLimiter } = require('../lib/rate-limit');
const { ORDER_NUMBER_RE } = require('../lib/order-number');
const config = require('../config');
const { run } = require('../db');
const { ah } = require('../lib/async-handler');

const router = express.Router();

router.get('/', ah(async (req, res) => {
  const [newest, best, sale, featured, categories] = await Promise.all([
    catalog.listProducts({ sort: 'newest', perPage: 8 }),
    catalog.listProducts({ sort: 'best', perPage: 4 }),
    catalog.listProducts({ sort: 'newest', onSale: true, perPage: 4 }),
    catalog.listProducts({ sort: 'featured', perPage: 4 }),
    catalog.allCategories(),
  ]);
  res.render('home', {
    title: `${config.brand.name} | تيشيرتات قطن مصري`,
    description: config.brand.tagline,
    newest, best, sale, featured,
    categories,
    hero: featured.items.find((p) => p.sale_price) || featured.items[0] || newest.items[0] || null,
  });
}));

function parseShopQuery(q) {
  const arr = (value) => (Array.isArray(value) ? value : value ? [value] : []).map(String);
  return {
    q: String(q.q || '').slice(0, 80),
    category: String(q.category || ''),
    colors: arr(q.color),
    sizes: arr(q.size),
    minPrice: q.min ? toPiasters(q.min) : null,
    maxPrice: q.max ? toPiasters(q.max) : null,
    sort: String(q.sort || 'newest'),
    onSale: q.sale === '1',
    inStock: q.stock === '1',
    page: Number(q.page) || 1,
    perPage: 12,
  };
}

router.get('/shop', ah(async (req, res) => {
  const filters = parseShopQuery(req.query);
  const [result, category, facets] = await Promise.all([
    catalog.listProducts(filters),
    filters.category ? catalog.categoryBySlug(filters.category) : Promise.resolve(null),
    catalog.facets(),
  ]);
  const title = filters.q
    ? `نتايج البحث عن «${filters.q}»`
    : category ? category.name : 'كل التيشيرتات';
  res.render('shop', {
    title: `${title} | ${config.brand.name}`,
    description: category?.description || 'كل تيشيرتات المتجر، فلترة بالمقاس واللون والسعر.',
    result, filters, category, facets, title,
  });
}));

router.get('/category/:slug', ah(async (req, res) => {
  const category = await catalog.categoryBySlug(req.params.slug);
  if (!category) return res.redirect('/shop');
  res.redirect(301, `/shop?category=${encodeURIComponent(category.slug)}`);
}));

router.get('/product/:slug', ah(async (req, res, next) => {
  const product = await catalog.getProduct(req.params.slug);
  if (!product) return next();
  res.render('product', {
    title: `${product.name} | ${config.brand.name}`,
    description: String(product.description || '').slice(0, 155),
    product,
  });
}));

router.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  res.redirect(q ? `/shop?q=${encodeURIComponent(q)}` : '/shop');
});

router.get('/pages/:slug', (req, res, next) => {
  const page = pages[req.params.slug];
  if (!page) return next();
  // A body line may be a function of the store settings (contact details), and one with
  // nothing behind it resolves to null and is left out instead of showing a placeholder.
  const body = page.body.map((line) => (typeof line === 'function' ? line(res.locals.site || {}) : line))
    .filter((line) => line != null && line !== '');
  res.render('pages/static', { title: `${page.title} | ${config.brand.name}`, page: { ...page, body } });
});

router.get('/track', (req, res) => {
  res.render('pages/track', { title: `تتبع الطلب | ${config.brand.name}`, error: null, value: '' });
});

function samePhone(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

router.post('/track', trackIpLimiter, trackOrderLimiter, ah(async (req, res) => {
  const orderNumber = String(req.body.order_number || '').trim().toUpperCase().replace(/\s+/g, '');
  const phone = String(req.body.phone || '').trim().replace(/[\s-]/g, '');
  const order = ORDER_NUMBER_RE.test(orderNumber) ? await orders.byNumber(orderNumber) : null;
  // One generic failure for "no such order" and "wrong phone": nothing to enumerate.
  if (!order || !samePhone(order.phone, phone)) {
    res.locals.trackFailed = true;
    return res.status(404).render('pages/track', {
      title: `تتبع الطلب | ${config.brand.name}`,
      error: 'مفيش طلب بالرقم ده مع الرقم اللي دخّلته. اتأكد منهم وجرب تاني.',
      value: '',
    });
  }
  req.session.orders = [...new Set([...(req.session.orders || []), orderNumber])];
  res.redirect(`/order/${orderNumber}`);
}));

router.get('/order/:number', ah(async (req, res, next) => {
  const orderNumber = String(req.params.number).toUpperCase();
  // Same answer whether the order exists or not, unless this session already proved ownership.
  if (!ORDER_NUMBER_RE.test(orderNumber) || !canViewOrder(req, orderNumber)) {
    return res.redirect('/track');
  }
  const order = await orders.byNumber(orderNumber);
  if (!order) return res.redirect('/track');
  const full = await orders.get(order.id);
  res.render('pages/order', {
    title: `الطلب ${order.order_number} | ${config.brand.name}`,
    order: full,
    justPlaced: req.query.placed === '1',
    destination: full.transfer_destination ? JSON.parse(full.transfer_destination) : null,
  });
}));

router.post('/newsletter', ah(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email) || email.length > 120) {
    req.flash('error', 'اكتب إيميل صحيح.');
    return res.redirect('/');
  }
  await run('INSERT INTO newsletter_subscribers (email) VALUES (?) ON CONFLICT (email) DO NOTHING', [email]);
  req.flash('success', 'شكراً! هنبعتلك أول ما ينزل حاجة جديدة.');
  res.redirect('/');
}));

router.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(`User-agent: *\nAllow: /\nDisallow: /admin\nSitemap: ${config.appUrl}/sitemap.xml\n`);
});

router.get('/sitemap.xml', ah(async (req, res) => {
  const [listing, categories] = await Promise.all([
    catalog.listProducts({ perPage: 48 }),
    catalog.allCategories(),
  ]);
  const products = listing.items;
  const urls = [`${config.appUrl}/`, `${config.appUrl}/shop`]
    .concat(categories.map((c) => `${config.appUrl}/shop?category=${c.slug}`))
    .concat(products.map((p) => `${config.appUrl}/product/${p.slug}`))
    .concat(Object.keys(pages).map((slug) => `${config.appUrl}/pages/${slug}`));
  res.type('application/xml').send(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
      urls.map((u) => `  <url><loc>${u}</loc></url>`).join('\n')}\n</urlset>`);
}));

module.exports = router;
