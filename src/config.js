'use strict';
/**
 * Single source of configuration. Everything secret comes from the environment;
 * nothing here ships with a real credential. Fails fast in production when a
 * required value is missing instead of silently running with a weak default.
 */
const path = require('path');
require('dotenv').config({ quiet: true });

const ROOT = path.resolve(__dirname, '..');

const fs = require('fs');

/** Bundled serverless builds copy the templates and static files next to the
 *  compiled function instead of keeping them in src/, so look in every layout a
 *  host might use (local checkout, Netlify function bundle, repo root). */
function assetDir(name) {
  const roots = [
    __dirname,
    path.join(__dirname, '..'),
    path.join(__dirname, '..', '..'),
    ROOT,
    path.join(ROOT, '..'),
  ];
  for (const root of roots) {
    for (const candidate of [path.join(root, name), path.join(root, 'src', name), path.join(root, 'netlify', 'functions', name)]) {
      try { if (fs.existsSync(candidate)) return candidate; } catch { /* ignore */ }
    }
  }
  return path.join(__dirname, name);
}
const isProd = (process.env.NODE_ENV || 'development') === 'production';

function fail(message) {
  console.error(`\n[config] ${message}\n`);
  process.exit(1);
}

if (isProd && !process.env.SESSION_SECRET) fail('SESSION_SECRET is required in production.');
if (isProd && process.env.SESSION_SECRET && process.env.SESSION_SECRET.length < 32) {
  fail('SESSION_SECRET must be at least 32 characters.');
}

const sessionSecret =
  process.env.SESSION_SECRET ||
  'dev-only-insecure-session-secret-change-me-0123456789';
if (!isProd && !process.env.SESSION_SECRET) {
  console.warn('[config] SESSION_SECRET not set - using an insecure development default.');
}

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const config = {
  root: ROOT,
  viewsDir: assetDir('views'),
  publicDir: assetDir('public'),
  contentDir: assetDir('content'),
  migrationsDir: assetDir(path.join('db', 'migrations')),
  env: process.env.NODE_ENV || 'development',
  isProd,
  port: num(process.env.PORT, 3000),
  appUrl: (process.env.APP_URL || `http://localhost:${num(process.env.PORT, 3000)}`).replace(/\/$/, ''),
  sessionSecret,
  sessionMaxAgeMs: 1000 * 60 * 60 * 24 * 14,
  dbFile: path.resolve(ROOT, process.env.DB_FILE || './data/store.db'),
  uploadsDir: path.resolve(ROOT, process.env.UPLOAD_DIR || './uploads'),
  privateProofsDir: path.join(path.dirname(path.resolve(ROOT, process.env.DB_FILE || './data/store.db')), 'transfer-proofs'),
  maxUploadBytes: num(process.env.MAX_UPLOAD_MB, 4) * 1024 * 1024,
  previewBanner: process.env.PREVIEW_BANNER === '1',
  trustProxy: process.env.TRUST_PROXY === '1',
  currency: process.env.CURRENCY || 'EGP',
  brand: {
    name: process.env.BRAND_NAME || 'VAYRO',
    nameAr: process.env.BRAND_NAME_AR || '',
    tagline: process.env.BRAND_TAGLINE || 'تيشيرتات قطن مصري، مطبوعة على مهله.',
  },
  commerce: {
    freeShippingOver: Math.round(num(process.env.FREE_SHIPPING_OVER, 1500) * 100),
    defaultShipping: Math.round(num(process.env.DEFAULT_SHIPPING_COST, 60) * 100),
    lowStockThreshold: num(process.env.LOW_STOCK_THRESHOLD, 3),
  },
  // Bump when a stylesheet or script changes: /static/* is served with a long cache,
  // so without this a returning visitor keeps the old file for a week.
  assetVersion: process.env.ASSET_VERSION || '2026-12-13c',
  security: {
    // bcrypt work factor for admin passwords. Tests lower it through BCRYPT_COST so the
    // suite does not spend seconds per login; production always runs the default 12.
    bcryptCost: Number(process.env.BCRYPT_COST) || 12,
  },
  adminSeed: {
    email: process.env.ADMIN_EMAIL || '',
    password: process.env.ADMIN_PASSWORD || '',
    name: process.env.ADMIN_NAME || 'مدير المتجر',
  },
};

module.exports = config;
