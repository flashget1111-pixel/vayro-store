'use strict';
/**
 * Entry point for hosts that run one function per request instead of a long-lived
 * process (Netlify). The database is Neon Postgres, so a fresh copy of the app has
 * nothing to restore: it connects straight to the shared database.
 *
 * Uploaded files still land in the temp folder, which a new copy does not keep.
 * Catalogue images come from the static bundle, so that only affects an admin
 * uploading a new photo or a customer attaching a transfer proof.
 */
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = process.env.NODE_ENV || 'production';
process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/vayro/uploads';
if (process.env.PREVIEW_BANNER == null) process.env.PREVIEW_BANNER = '1';
process.env.TRUST_PROXY = '1';

const serverless = require('serverless-http');
const config = require('../config');

const BINARY = ['image/*', 'font/*', 'application/pdf', 'application/octet-stream'];

/** The lambda-style request has no socket, so Express cannot work out req.ip on its
 *  own and the rate limiter refuses to run. Netlify always sends the visitor address
 *  in x-forwarded-for, so hand that to Express directly. */
function applyClientIp(request, event) {
  const raw = (event.headers && (event.headers['x-forwarded-for'] || event.headers['client-ip'])) || '';
  const source = String(raw).split(',')[0].trim();
  if (!source) return;
  try { Object.defineProperty(request, 'ip', { value: source, configurable: true, writable: true }); } catch { /* ignore */ }
  try { Object.defineProperty(request, 'ips', { value: [source], configurable: true, writable: true }); } catch { /* ignore */ }
  if (request.socket && !request.socket.remoteAddress) request.socket.remoteAddress = source;
  if (request.connection && !request.connection.remoteAddress) request.connection.remoteAddress = source;
}

function buildHandler(app) {
  return serverless(app, { binary: BINARY, request: applyClientIp });
}

let handler = null;
let booting = null;

async function demoTransferSettings() {
  try {
    await require('../services/settings').update({
      instapay_address: 'demo-do-not-pay@instapay',
      instapay_name: 'DEMO ONLY - لا تحوّل',
      wallet_provider: 'محفظة تجريبية',
      wallet_number: '00000000000',
      wallet_name: 'DEMO ONLY - لا تحوّل',
      transfer_note: 'نسخة تجريبية: متحوّليش فلوس. البيانات دي وهمية.',
    }, { adminId: 1, ip: 'serverless' });
  } catch (err) {
    console.error('[boot] demo transfer settings failed:', err.message);
  }
}

/** Only the very first deploy of an empty database builds the sample catalogue. */
async function seedIfEmpty() {
  const { get } = require('../db');
  const row = await get('SELECT COUNT(*) AS c FROM products');
  if (Number(row.c) > 0) return false;
  await require('../db/seed').seed();
  await demoTransferSettings();
  return true;
}

async function boot() {
  fs.mkdirSync(path.resolve(config.uploadsDir), { recursive: true });
  const { migrate } = require('../db/migrate');
  const { createApp } = require('../app');
  await migrate();
  const seeded = await seedIfEmpty();
  handler = buildHandler(createApp());
  console.log('[boot] ready, seeded:', seeded);
}

async function ensureBooted() {
  if (handler) return;
  if (!booting) booting = boot().finally(() => { booting = null; });
  await booting;
}

async function invoke(event, context) {
  await ensureBooted();
  return handler(event, context);
}

module.exports = { handler: invoke, boot };
