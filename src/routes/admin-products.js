'use strict';
const express = require('express');
const multer = require('multer');
const products = require('../services/admin-products');
const catalog = require('../services/catalog');
const { upload } = require('../lib/upload');
const { adminWriteLimiter } = require('../lib/rate-limit');
const { AppError } = require('../lib/errors');

const router = express.Router();

const uploader = upload.checkedArray('images', 6);
function handleUpload(req, res, next) {
  uploader(req, res, (err) => {
    if (!err) return next();
    const message = err instanceof multer.MulterError
      ? (err.code === 'LIMIT_FILE_SIZE' ? 'الصورة كبيرة أوي. الحد الأقصى ٤ ميجا للصورة.' : 'مشكلة في رفع الصور.')
      : err.message;
    req.flash('error', message);
    res.redirect(`/admin/products/${req.params.id}`);
  });
}

function formValues(body) {
  return {
    name: body.name || '', sku: body.sku || '', slug: body.slug || '',
    description: body.description || '', material: body.material || '',
    category_id: body.category_id || '', base_price: body.base_price || '',
    sale_price: body.sale_price || '', status: body.status || 'active',
    is_featured: body.is_featured === '1',
  };
}

router.get('/products', async (req, res, next) => {
  try {
  const result = await products.list({
    q: String(req.query.q || '').trim(),
    status: String(req.query.status || ''),
    page: Number(req.query.page) || 1,
  });
  res.render('admin/products', {
    title: 'المنتجات', active: 'products', result,
    q: req.query.q || '', status: req.query.status || '',
  });
  } catch (err) { next(err); }
});

router.get('/products/new', async (req, res, next) => {
  try {
    res.render('admin/product-form', {
      title: 'منتج جديد', active: 'products', product: null,
      categories: await catalog.allCategories(), errors: {}, values: {},
    });
  } catch (err) { next(err); }
});

router.post('/products', adminWriteLimiter, async (req, res, next) => {
  try {
    const result = await products.create(req.body, { adminId: req.session.admin.id, ip: req.ip });
    if (!result.ok) {
      return res.status(400).render('admin/product-form', {
        title: 'منتج جديد', active: 'products', product: null,
        categories: await catalog.allCategories(), errors: result.errors, values: formValues(req.body),
      });
    }
    req.flash('success', 'المنتج اتضاف. ضيف صور وحدّد المخزون.');
    res.redirect(`/admin/products/${result.id}`);
  } catch (err) { next(err); }
});

router.get('/products/:id', async (req, res, next) => {
  const product = await products.get(Number(req.params.id));
  if (!product) return next();
  res.render('admin/product-form', {
    title: product.name, active: 'products', product,
    categories: await catalog.allCategories(), errors: {}, values: product,
  });
});

router.post('/products/:id', adminWriteLimiter, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const result = await products.update(id, req.body, { adminId: req.session.admin.id, ip: req.ip });
    if (!result.ok) {
      return res.status(400).render('admin/product-form', {
        title: 'تعديل منتج', active: 'products', product: await products.get(id),
        categories: await catalog.allCategories(), errors: result.errors, values: formValues(req.body),
      });
    }
    req.flash('success', 'التعديلات اتحفظت.');
    res.redirect(`/admin/products/${id}`);
  } catch (err) { next(err); }
});

router.post('/products/:id/images', adminWriteLimiter, handleUpload, async (req, res, next) => {
  try {
    if (!req.files || !req.files.length) {
      req.flash('error', 'اختار صورة الأول.');
      return res.redirect(`/admin/products/${req.params.id}`);
    }
    const count = await products.addImages(Number(req.params.id), req.files,
      { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', `اتضافت ${count} صورة.`);
    res.redirect(`/admin/products/${req.params.id}`);
  } catch (err) { next(err); }
});

router.post('/products/:id/images/:imageId/delete', adminWriteLimiter, async (req, res, next) => {
  try {
    await products.deleteImage(Number(req.params.imageId),
      { adminId: req.session.admin.id, ip: req.ip, productId: Number(req.params.id) });
    req.flash('success', 'الصورة اتشالت.');
    res.redirect(`/admin/products/${req.params.id}`);
  } catch (err) { next(err); }
});

router.post('/products/:id/variants/:variantId', adminWriteLimiter, async (req, res, next) => {
  try {
    await products.updateVariant(Number(req.params.variantId), req.body,
      { adminId: req.session.admin.id, ip: req.ip, productId: Number(req.params.id) });
    req.flash('success', 'المخزون اتحدّث.');
    res.redirect(`/admin/products/${req.params.id}#variants`);
  } catch (err) {
    if (err instanceof AppError) {
      req.flash('error', err.message);
      return res.redirect(`/admin/products/${req.params.id}#variants`);
    }
    next(err);
  }
});

router.post('/products/:id/status', adminWriteLimiter, async (req, res, next) => {
  try {
    await products.setStatus(Number(req.params.id), String(req.body.status),
      { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', 'حالة المنتج اتغيرت.');
    res.redirect(`/admin/products/${req.params.id}`);
  } catch (err) { next(err); }
});

router.post('/products/:id/price', adminWriteLimiter, async (req, res, next) => {
  try {
    await products.setPrice(Number(req.params.id), req.body, { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', 'السعر اتحدّث.');
  } catch (err) {
    if (!(err instanceof AppError)) return next(err);
    req.flash('error', err.message);
  }
  res.redirect('/admin/products');
});

router.post('/products/:id/delete', adminWriteLimiter, async (req, res, next) => {
  try {
    await products.remove(Number(req.params.id), { adminId: req.session.admin.id, ip: req.ip });
    req.flash('success', 'المنتج اتمسح.');
    res.redirect('/admin/products');
  } catch (err) {
    if (err instanceof AppError) {
      req.flash('error', err.message);
      return res.redirect(`/admin/products/${req.params.id}`);
    }
    next(err);
  }
});

module.exports = router;
