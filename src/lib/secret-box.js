'use strict';
/** AES-256-GCM for secrets stored in the database (TOTP seeds). The key never lives in the database. */
const crypto = require('crypto');
const config = require('../config');

function key() {
  const material = process.env.APP_ENCRYPTION_KEY || config.sessionSecret;
  return Buffer.from(crypto.hkdfSync('sha256', material, 'vayro-salt-v1', 'totp-secret-box', 32));
}

function seal(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

function open(sealed) {
  const [v, iv, tag, ct] = String(sealed).split(':');
  if (v !== 'v1') throw new Error('unknown secret format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

module.exports = { seal, open };
