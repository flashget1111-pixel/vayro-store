'use strict';
/** Usage: npm run admin:reset-2fa -- owner@example.com   (needs shell access to the server) */
const { db } = require('../src/db');
const { migrate } = require('../src/db/migrate');
migrate();
const email = String(process.argv[2] || '').trim().toLowerCase();
const admin = email && db.prepare('SELECT id FROM admins WHERE email = ?').get(email);
if (!admin) { console.error('Usage: npm run admin:reset-2fa -- <admin email>  (no such admin)'); process.exit(1); }
require('../src/services/twofa').reset(admin.id);
console.log(`2FA reset for ${email}. They must enrol an authenticator at next login.`);
