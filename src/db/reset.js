'use strict';
/** Drops the SQLite file and rebuilds it with migrations + sample data. */
const fs = require('fs');
const config = require('../config');

for (const suffix of ['', '-wal', '-shm']) {
  const file = config.dbFile + suffix;
  if (fs.existsSync(file)) fs.unlinkSync(file);
}
console.log('[reset] database removed');
const { seed } = require('./seed');
seed();
