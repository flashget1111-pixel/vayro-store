'use strict';
/**
 * Postgres access for the whole app.
 *
 * The app used to run on SQLite in a temp folder with a snapshot as backup, which
 * meant every fresh serverless copy paid seconds to restore. Neon is now the live
 * database and this module is the only place that talks to it.
 *
 * Call sites keep SQLite's `?` placeholders: rewritePlaceholders turns them into
 * $1..$n so the hundreds of existing queries did not have to change.
 */
const { Pool, types } = require('pg');

// SQLite returned real numbers for COUNT(), SUM() and other aggregates. Postgres sends
// int8 and numeric as strings to protect precision, which turns `a + b` into string
// concatenation and makes strict comparisons fail. Money here is integer piastres and
// row counts are small, so numbers are safe and are what the rest of the app expects.
types.setTypeParser(20, (value) => (value === null ? null : Number(value)));   // int8 / bigint
types.setTypeParser(1700, (value) => (value === null ? null : Number(value))); // numeric

const connectionString = process.env.DATABASE_URL || process.env.NEON_DATABASE_URL;
if (!connectionString) throw new Error('[db] DATABASE_URL is not set');

/** Neon always wants TLS; a local Postgres in CI has none, so decide from the URL. */
function sslFor(url) {
  try {
    const parsed = new URL(url);
    if (/^(localhost|127\.0\.0\.1|::1)$/.test(parsed.hostname)) return false;
    return { rejectUnauthorized: false };
  } catch {
    return { rejectUnauthorized: false };
  }
}

const pool = new Pool({
  connectionString,
  max: Number(process.env.PG_POOL_MAX) || 4,
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 10_000,
  // Neon's pooler terminates TLS with a certificate this runtime does not carry.
  ssl: sslFor(connectionString),
});

pool.on('error', (err) => console.error('[db] idle client error:', err.message));

/** `?` -> `$1..$n`, skipping anything inside a quoted string. */
function rewritePlaceholders(sql) {
  let out = '';
  let n = 0;
  let quote = null;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; out += ch; continue; }
    if (ch === '?') { n += 1; out += `$${n}`; continue; }
    out += ch;
  }
  return out;
}

/** SQLite spellings that have a Postgres equivalent. */
function translate(sql) {
  let text = String(sql);
  text = text.replace(/INSERT\s+OR\s+IGNORE\s+INTO/gi, 'INSERT INTO');
  if (/INSERT INTO/i.test(text) && !/ON CONFLICT/i.test(text) && /INSERT OR IGNORE/i.test(sql)) {
    text = `${text} ON CONFLICT DO NOTHING`;
  }
  text = text.replace(/\bdatetime\('now'\)/gi,
    `to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);
  return text;
}

function prepare(sql) {
  const text = rewritePlaceholders(translate(sql));
  return text;
}

/** Query counting for latency work: PG_COUNT_QUERIES=1 prints how many queries a request made. */
const countQueries = process.env.PG_COUNT_QUERIES === '1';
const queryStats = { count: 0 };
if (countQueries) {
  process.on('exit', () => console.log(`[db] ${queryStats.count} queries`));
}

async function all(sql, params = []) {
  if (countQueries) queryStats.count += 1;
  const res = await pool.query(prepare(sql), params);
  return res.rows;
}

async function get(sql, params = []) {
  if (countQueries) queryStats.count += 1;
  const res = await pool.query(prepare(sql), params);
  return res.rows[0];
}

/** True when the error is "column id does not exist": the table is keyed by something else. */
const noIdColumn = (err) => err && err.code === '42703' && /"id"/.test(String(err.message));

/** Returns { changes, lastInsertRowid } like better-sqlite3's run(). */
async function run(sql, params = []) {
  if (countQueries) queryStats.count += 1;
  const base = prepare(sql);
  const wantsId = /^\s*insert/i.test(base) && !/returning/i.test(base);
  try {
    const res = await pool.query(wantsId ? `${base} RETURNING id` : base, params);
    return { changes: res.rowCount, lastInsertRowid: res.rows[0] ? res.rows[0].id : undefined };
  } catch (err) {
    // A table keyed by something other than an id (settings) has no id to return.
    if (!wantsId || !noIdColumn(err)) throw err;
    const res = await pool.query(base, params);
    return { changes: res.rowCount, lastInsertRowid: undefined };
  }
}

async function exec(sql) {
  await pool.query(translate(sql));
}

/**
 * Runs fn inside a transaction. fn receives a small client with the same helpers,
 * so a checkout can lock rows, check stock and write the order atomically.
 */
async function tx(fn) {
  const client = await pool.connect();
  const api = {
    all: async (sql, params = []) => (await client.query(prepare(sql), params)).rows,
    get: async (sql, params = []) => (await client.query(prepare(sql), params)).rows[0],
    run: async (sql, params = []) => {
      const base = prepare(sql);
      const wantsId = /^\s*insert/i.test(base) && !/returning/i.test(base);
      try {
        const res = await client.query(wantsId ? `${base} RETURNING id` : base, params);
        return { changes: res.rowCount, lastInsertRowid: res.rows[0] ? res.rows[0].id : undefined };
      } catch (err) {
        if (!wantsId || !noIdColumn(err)) throw err;
        const res = await client.query(base, params);
        return { changes: res.rowCount, lastInsertRowid: undefined };
      }
    },
    exec: async (sql) => { await client.query(translate(sql)); },
  };
  try {
    await client.query('BEGIN');
    const result = await fn(api);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* connection already gone */ }
    throw err;
  } finally {
    client.release();
  }
}

async function close() { await pool.end(); }

module.exports = {
  all, get, run, exec, tx, close, pool, rewritePlaceholders, nowIso: () => new Date().toISOString(),
  queryStats,
};
