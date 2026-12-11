'use strict';
/**
 * Moves the live data out of the SQLite snapshot and into Postgres.
 *
 * The store used to keep one SQLite file inside a Neon snapshot row. This reads that
 * row, unpacks the file, and copies every table into the Postgres schema with the
 * same ids, so nothing the user already has (products, variants, settings, the admin
 * account) is lost or renumbered. Safe to re-run: rows are inserted with ON CONFLICT
 * DO NOTHING and the id sequences are reset afterwards.
 *
 *   DATABASE_URL=postgresql://... node scripts/migrate-snapshot.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const Database = require('better-sqlite3');
const { all, get, run, exec } = require('../src/db');

// Parents before children, so foreign keys hold at every step.
const ORDER = [
  'categories', 'colors', 'sizes',
  'products', 'product_images', 'product_variants',
  'shipping_zones', 'coupons', 'settings',
  'admins', 'admin_recovery_codes',
  'customers', 'addresses',
  'carts', 'cart_items',
  'orders', 'order_items', 'order_notes', 'inventory_movements',
  'audit_log', 'newsletter_subscribers',
];

async function unpackSnapshot() {
  const row = await get('SELECT data FROM vayro_snapshots ORDER BY id DESC LIMIT 1');
  if (!row) throw new Error('no snapshot row in vayro_snapshots');
  const bundle = JSON.parse(zlib.gunzipSync(Buffer.from(row.data, 'base64')).toString('utf8'));
  const entry = (bundle.entries || []).find((e) => e[0] === 'store.db');
  if (!entry) throw new Error('snapshot has no store.db entry');
  const file = path.join(os.tmpdir(), `vayro-migrate-${Date.now()}.db`);
  fs.writeFileSync(file, Buffer.from(entry[1], 'base64'));
  return file;
}

async function pgColumns(table) {
  const rows = await all(`SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ? ORDER BY ordinal_position`, [table]);
  return rows.map((r) => r.column_name);
}

async function migrate() {
  const file = await unpackSnapshot();
  console.log('[migrate-data] unpacked snapshot to', file);
  const lite = new Database(file, { readonly: true, fileMustExist: true });
  const sqliteTables = new Set(lite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));

  const summary = [];
  for (const table of ORDER) {
    if (!sqliteTables.has(table)) { summary.push(`${table}: not in snapshot`); continue; }
    const source = lite.prepare(`SELECT * FROM "${table}"`).all();
    if (!source.length) { summary.push(`${table}: 0 rows`); continue; }
    const columns = await pgColumns(table);
    if (!columns.length) { summary.push(`${table}: no Postgres table, skipped`); continue; }
    let inserted = 0;
    let skipped = 0;
    for (const row of source) {
      const cols = columns.filter((c) => Object.prototype.hasOwnProperty.call(row, c));
      if (!cols.length) continue;
      const values = cols.map((c) => {
        const v = row[c];
        if (v === undefined) return null;
        if (typeof v === 'boolean') return v ? 1 : 0;
        if (Buffer.isBuffer(v)) return v.toString('utf8');
        return v;
      });
      const sql = `INSERT INTO ${table} (${cols.join(', ')})
        VALUES (${cols.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`;
      try {
        const res = await run(sql, values);
        inserted += res.changes;
      } catch (err) {
        // A row pointing at a parent that is not in the snapshot any more (an old
        // admin's recovery codes, for example) cannot come across; count it.
        skipped += 1;
        if (skipped === 1) console.log(`[migrate-data] ${table}: first skipped row - ${err.message}`);
      }
    }
    summary.push(`${table}: ${inserted}/${source.length} rows${skipped ? `, ${skipped} skipped` : ''}`);
    console.log(`[migrate-data] ${table}: ${inserted}/${source.length}${skipped ? ` (${skipped} skipped)` : ''}`);
  }

  // Explicit ids do not advance an identity column, so the next insert would collide.
  for (const table of ORDER) {
    try {
      await exec(`SELECT setval(pg_get_serial_sequence('${table}', 'id'),
        COALESCE((SELECT MAX(id) FROM ${table}), 1))`);
    } catch (err) { console.log(`[migrate-data] sequence skip ${table}: ${err.message}`); }
  }
  lite.close();
  fs.unlink(file, () => {});
  return summary;
}

if (require.main === module) {
  migrate()
    .then((summary) => {
      console.log('[migrate-data] done');
      for (const line of summary) console.log('  ', line);
      return require('../src/db').close();
    })
    .then(() => process.exit(0))
    .catch((err) => { console.error('[migrate-data] failed:', err.message); process.exit(1); });
}

module.exports = { migrate };
