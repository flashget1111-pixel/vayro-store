'use strict';
/**
 * Entry point for hosts that run one function per request instead of a long-lived
 * process (Netlify). There is no disk to keep, so the database and the uploaded
 * files live in the temp folder and are rebuilt from the Neon snapshot on a cold
 * start. Writes are serialised with a lock in Neon and saved back immediately.
 */
const fs = require('fs');
const path = require('path');

process.env.NODE_ENV = process.env.NODE_ENV || 'production';
process.env.DB_FILE = process.env.DB_FILE || '/tmp/vayro/data/store.db';
process.env.UPLOAD_DIR = process.env.UPLOAD_DIR || '/tmp/vayro/uploads';
if (process.env.PREVIEW_BANNER == null) process.env.PREVIEW_BANNER = '1';
process.env.TRUST_PROXY = '1';

const serverless = require('serverless-http');
const config = require('../config');
const snapshot = require('../services/snapshot');

// Nothing here may require the database module at load time: it opens (and therefore
// creates) the SQLite file, and restore() only runs when the file is still absent.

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
let localVersion = -1;

function demoTransferSettings() {
  try {
    require('../services/settings').update({
      instapay_address: 'demo-do-not-pay@instapay',
      instapay_name: 'DEMO ONLY - لا تحوّل',
      wallet_provider: 'محفظة تجريبية',
      wallet_number: '00000000000',
      wallet_name: 'DEMO ONLY - لا تحوّل',
      transfer_note: 'نسخة تجريبية: متحوّلش فلوس. البيانات دي وهمية.',
    }, { adminId: 1, ip: 'serverless' });
  } catch (err) {
    console.error('[boot] demo transfer settings failed:', err.message);
  }
}

/** True when this database has never been migrated, so the demo catalogue has to be
 *  built. Reading the file directly avoids the app's own module creating it first. */
function hasSchema() {
  try {
    const Database = require('better-sqlite3');
    const probe = new Database(config.dbFile, { readonly: true, fileMustExist: true });
    try {
      return probe.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name = 'products'").get().c > 0;
    } finally { probe.close(); }
  } catch {
    return false;
  }
}

async function boot() {
  fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
  fs.mkdirSync(path.resolve(config.uploadsDir), { recursive: true });

  console.log('[boot] snapshot restore:', await snapshot.restore());
  const fresh = !hasSchema();

  const { migrate } = require('../db/migrate');
  const { createApp } = require('../app');
  migrate();
  const { db } = require('../db');
  if (fresh) {
    require('../db/seed').seed();
    demoTransferSettings();
  }
  localVersion = (await snapshot.remoteVersion().catch(() => null)) ?? -1;
  handler = buildHandler(createApp());
  console.log('[boot] ready, snapshot version', localVersion);
}

async function ensureBooted() {
  if (handler) return;
  if (!booting) booting = boot().finally(() => { booting = null; });
  await booting;
}

async function reloadFromRemote() {
  const buffer = await snapshot.download();
  if (!buffer) return false;
  const { close, reopen } = require('../db');
  const { createApp } = require('../app');
  close();
  snapshot.extractBundle(buffer);
  reopen();
  handler = buildHandler(createApp());
  return true;
}

const isWrite = (event) => {
  const method = String(event.httpMethod || 'GET').toUpperCase();
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
};

async function invoke(event, context) {
  await ensureBooted();
  const write = isWrite(event);
  const persistent = snapshot.remoteEnabled();
  let locked = false;

  try {
    if (write && persistent) {
      locked = await snapshot.acquireLock(15).catch(() => false);
      const version = await snapshot.remoteVersion().catch(() => null);
      if (locked && version !== null && version !== localVersion) {
        await reloadFromRemote().catch((err) => console.error('[boot] reload failed:', err.message));
        localVersion = version;
      }
    }

    const response = await handler(event, context);

    if (write && persistent) {
      try {
        localVersion = await snapshot.saveBundle(require('../db').db, (localVersion < 0 ? 0 : localVersion) + 1);
      } catch (err) {
        console.error('[boot] snapshot save failed:', err.message);
      }
    }
    return response;
  } finally {
    if (locked) await snapshot.releaseLock().catch(() => {});
  }
}

module.exports = { handler: invoke, boot };
