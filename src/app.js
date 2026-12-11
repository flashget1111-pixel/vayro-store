'use strict';
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const config = require('./config');
const { PgSessionStore } = require('./lib/pg-session-store');
const { csrf } = require('./lib/csrf');
const { context, fallbackLocals } = require('./lib/middleware');
const { notFound, AppError } = require('./lib/errors');
const { get: dbGet } = require('./db');
const { globalLimiter } = require('./lib/rate-limit');

function createApp() {
  const app = express();
  // Register the engine by hand: Express otherwise resolves the template engine with a
  // runtime require() by name, which a bundled serverless build cannot resolve.
  app.engine('ejs', require('ejs').__express);
  app.set('view engine', 'ejs');
  app.set('views', config.viewsDir);
  app.set('trust proxy', config.trustProxy ? 1 : false);
  app.disable('x-powered-by');

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        upgradeInsecureRequests: config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  }));

  if (config.previewBanner) {
    app.use((req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); next(); });
  }
  app.use(globalLimiter);

  app.use(express.urlencoded({ extended: false, limit: '200kb' }));
  app.use(express.json({ limit: '200kb' }));

  app.get('/favicon.ico', (req, res) => res.redirect(302, '/static/img/favicon.svg'));

  app.use('/static', express.static(config.publicDir, {
    maxAge: config.isProd ? '30d' : 0,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.woff2')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    },
  }));
  app.use('/uploads', express.static(config.uploadsDir, {
    maxAge: '7d',
    setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
  }));

  // Before the session and the template context: a health check should cost one query,
  // not a session read, a settings read and a cart count.
  app.get('/healthz', async (req, res) => {
    try {
      const row = await dbGet('SELECT COUNT(*) AS c FROM products');
      res.json({ ok: true, products: Number(row.c), env: config.env });
    } catch (err) {
      res.status(503).json({ ok: false, error: err.message, env: config.env });
    }
  });

  app.use(session({
    name: config.isProd ? '__Host-vayro.sid' : 'vayro.sid',
    secret: config.sessionSecret,
    store: new PgSessionStore(),
    resave: false,
    saveUninitialized: true,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.isProd,
      maxAge: config.sessionMaxAgeMs,
    },
  }));

  // Pages with personal or admin data must never be cached by browsers or shared proxies.
  app.use(['/admin', '/order', '/track', '/checkout', '/cart'], (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  app.use(csrf);
  app.use(context);

  app.use('/', require('./routes/storefront'));
  app.use('/', require('./routes/cart'));
  app.use('/', require('./routes/checkout'));
  app.use('/admin', require('./routes/admin'));

  app.use(notFound);

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) console.error('[error]', err);
    const message = err instanceof AppError ? err.message : 'حصل خطأ في السيرفر. جرب تاني بعد شوية.';
    if (req.accepts(['html', 'json']) === 'json' || req.xhr || req.path.startsWith('/api')) {
      return res.status(status).json({ error: message, code: err.code || 'error' });
    }
    if (res.headersSent) return next(err);
    fallbackLocals(req, res);
    res.status(status).render('pages/error', {
      title: status === 404 ? 'مش موجود' : 'خطأ',
      status,
      message,
      hint: status === 404 ? 'اتأكد من الرابط أو ارجع للصفحة الرئيسية.' : 'لو المشكلة كملت، كلمنا.',
    }, (renderErr, html) => {
      if (renderErr) {
        console.error('[error-page]', renderErr.message);
        return res.type('text/plain').send('Error');
      }
      res.send(html);
    });
  });

  return app;
}

module.exports = { createApp, AppError };
