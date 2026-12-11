'use strict';
const config = require('./src/config');
const { createApp } = require('./src/app');
const { migrate } = require('./src/db/migrate');
const snapshot = require('./src/services/snapshot');

async function main() {
  console.log('[snapshot] restore:', await snapshot.restore());

  migrate();
  const { db } = require('./src/db');
  const snap = snapshot.start(db);
  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`\n  ${config.brand.name} store running on ${config.appUrl}  (${config.env})\n`);
  });

  function shutdown(signal) {
    console.log(`\n[${signal}] closing...`);
    snap.flush().catch(() => {}).finally(() => server.close(() => process.exit(0)));
    setTimeout(() => process.exit(1), 8000).unref();
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[fatal]', err && err.stack ? err.stack : err);
  process.exit(1);
});
