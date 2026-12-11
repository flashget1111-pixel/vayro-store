'use strict';
/* Local check of the Netlify entry point: same handler, fake event objects. */
const fs = require('fs');
const path = require('path');

const tmp = fs.mkdtempSync('/tmp/vayro-smoke-');
process.env.NODE_ENV = 'development';
process.env.DB_FILE = path.join(tmp, 'data', 'store.db');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
process.env.PREVIEW_BANNER = '1';
delete process.env.NEON_DATABASE_URL;
delete process.env.PERSIST_DIR;

const { handler } = require('../src/serverless/boot');

const call = (method, url, { body, headers = {} } = {}) => handler({
  httpMethod: method,
  path: url.split('?')[0],
  rawUrl: `http://localhost${url}`,
  headers: { host: 'localhost', 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https', ...headers },
  queryStringParameters: Object.fromEntries(new URLSearchParams(url.split('?')[1] || '')),
  body: body || null,
  isBase64Encoded: false,
}, { callbackWaitsForEmptyEventLoop: false });

(async () => {
  let res = await call('GET', '/');
  console.log('home', res.statusCode, (res.body || '').length, /VAYRO|فايرو|تيشيرت/.test(res.body || ''));
  const cookies = [].concat(res.headers['set-cookie'] || res.multiValueHeaders?.['set-cookie'] || []);
  const sid = (cookies[0] || '').split(';')[0];
  res = await call('GET', '/shop', { headers: { cookie: sid } });
  console.log('shop', res.statusCode, (res.body || '').length);
  res = await call('GET', '/checkout', { headers: { cookie: sid } });
  console.log('checkout', res.statusCode);
  res = await call('GET', '/static/css/' + (require('fs').readdirSync('src/public/css')[0]));
  console.log('css', res.statusCode, res.isBase64Encoded ? 'base64' : 'text', String(res.body || '').length);
  res = await call('GET', '/admin/login');
  console.log('admin login', res.statusCode);
  const dbFile = process.env.DB_FILE;
  console.log('db created', fs.existsSync(dbFile), fs.statSync(dbFile).size);
})();
