'use strict';
const { all, run } = require('../db');
const { invalidate } = require('../lib/request-cache');
const { log } = require('./audit');

const KEYS = ['instapay_address', 'instapay_name', 'wallet_provider', 'wallet_number', 'wallet_name', 'transfer_note'];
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

async function all_() {
  const rows = await all('SELECT key, value FROM settings');
  const map = {};
  for (const key of [...KEYS, ...SITE_KEYS]) map[key] = '';
  for (const row of rows) map[row.key] = row.value || '';
  return map;
}

async function get() {
  const every = await all_();
  const map = {};
  for (const key of KEYS) map[key] = every[key];
  return map;
}

/** A method is only offered when its destination details are actually filled in. */
function availability(settings) {
  return {
    cod: true,
    instapay: Boolean((settings.instapay_address || '').trim() && (settings.instapay_name || '').trim()),
    wallet: Boolean((settings.wallet_number || '').trim() && (settings.wallet_name || '').trim()),
  };
}

function destination(method, settings) {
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

async function writeValues(values, keys, { adminId, ip, entity }) {
  invalidate('settings');
  const before = await all_();
  const now = new Date().toISOString();
  const changed = {};
  for (const key of keys) {
    if (typeof values[key] !== 'string') continue;
    const clean = values[key].trim().slice(0, 300);
    if (clean === before[key]) continue;
    await run(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`, [key, clean, now]);
    changed[key] = { from: before[key], to: clean };
  }
  if (Object.keys(changed).length) {
    await log({ actorType: 'admin', actorId: adminId, action: 'settings.update', entity: 'settings', entityId: entity, meta: changed, ip });
  }
  return { changed: Object.keys(changed).length > 0, changedKeys: Object.keys(changed) };
}

async function update(values, ctx) {
  return writeValues(values, KEYS, { ...ctx, entity: 'payments' });
}

async function updateSite(values, ctx) {
  return writeValues(values, SITE_KEYS, { ...ctx, entity: 'site' });
}

module.exports = { KEYS, SITE_KEYS, LABELS, get, all: all_, availability, destination, update, updateSite, invalidate: () => invalidate('settings') };
