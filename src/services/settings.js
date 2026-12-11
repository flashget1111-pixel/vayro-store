'use strict';
const { db } = require('../db');
const { log } = require('./audit');

const KEYS = ['instapay_address', 'instapay_name', 'wallet_provider', 'wallet_number', 'wallet_name', 'transfer_note'];
/** Store identity and contact details the owner edits himself from the panel. */
const SITE_KEYS = ['brand_name', 'brand_tagline', 'contact_phone', 'contact_whatsapp', 'contact_email',
  'contact_address', 'social_instagram', 'social_facebook', 'social_tiktok', 'announcement'];
const LABELS = {
  instapay_address: 'عنوان إنستاباي',
  instapay_name: 'اسم صاحب الحساب (إنستاباي)',
  wallet_provider: 'اسم المحفظة',
  wallet_number: 'رقم المحفظة',
  wallet_name: 'اسم صاحب المحفظة',
  transfer_note: 'ملاحظة للعميل',
};

function get() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = {};
  for (const key of KEYS) map[key] = '';
  for (const row of rows) map[row.key] = row.value || '';
  return map;
}

/** A method is only offered when its destination details are actually filled in. */
function availability(settings = get()) {
  return {
    cod: true,
    instapay: Boolean(settings.instapay_address.trim() && settings.instapay_name.trim()),
    wallet: Boolean(settings.wallet_number.trim() && settings.wallet_name.trim()),
  };
}

function destination(method, settings = get()) {
  if (method === 'instapay') {
    return { method, address: settings.instapay_address, name: settings.instapay_name, note: settings.transfer_note };
  }
  if (method === 'wallet') {
    return {
      method, provider: settings.wallet_provider, number: settings.wallet_number,
      name: settings.wallet_name, note: settings.transfer_note,
    };
  }
  return null;
}

function update(values, { adminId, ip }) {
  const before = get();
  const write = db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  const now = new Date().toISOString();
  const changed = {};
  for (const key of KEYS) {
    if (typeof values[key] !== 'string') continue;
    const clean = values[key].trim().slice(0, 200);
    if (clean === before[key]) continue;
    write.run(key, clean, now);
    changed[key] = { from: before[key], to: clean };
  }
  if (Object.keys(changed).length) {
    log({ actorType: 'admin', actorId: adminId, action: 'settings.update', entity: 'settings',
      entityId: 'payments', meta: changed, ip });
  }
  return { changed: Object.keys(changed).length > 0, changedKeys: Object.keys(changed) };
}

/** Everything the storefront reads: payment keys plus the site identity keys. */
function all() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = {};
  for (const key of [...KEYS, ...SITE_KEYS]) map[key] = '';
  for (const row of rows) map[row.key] = row.value || '';
  return map;
}

function writeValues(values, keys, { adminId, ip, entity }) {
  const before = all();
  const write = db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  const now = new Date().toISOString();
  const changed = {};
  for (const key of keys) {
    if (typeof values[key] !== 'string') continue;
    const clean = values[key].trim().slice(0, 300);
    if (clean === before[key]) continue;
    write.run(key, clean, now);
    changed[key] = { from: before[key], to: clean };
  }
  if (Object.keys(changed).length) {
    log({ actorType: 'admin', actorId: adminId, action: 'settings.update', entity: 'settings', entityId: entity, meta: changed, ip });
  }
  return { changed: Object.keys(changed).length > 0, changedKeys: Object.keys(changed) };
}

function updateSite(values, ctx) {
  return writeValues(values, SITE_KEYS, { ...ctx, entity: 'site' });
}

module.exports = { KEYS, SITE_KEYS, LABELS, get, all, availability, destination, update, updateSite };
