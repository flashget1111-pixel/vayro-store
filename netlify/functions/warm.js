'use strict';
/**
 * Keeps one copy of the app and the Neon database awake.
 *
 * Every cold copy of the app has to pull the snapshot from Neon, and Neon's free
 * database suspends itself when idle, so the first visitor after a quiet spell pays
 * several seconds. A request every five minutes keeps both warm. It does not fix the
 * cold-start cost; it stops the site falling over between visits.
 */
const APP_URL = process.env.APP_URL || 'https://vayro-store-c4bu.netlify.app';

exports.handler = async () => {
  const started = Date.now();
  const out = { at: new Date().toISOString() };
  try {
    const res = await fetch(`${APP_URL}/healthz`, { headers: { 'user-agent': 'vayro-keep-warm' } });
    out.app = res.status;
    out.body = (await res.text()).slice(0, 120);
  } catch (err) {
    out.appError = err.message;
  }
  out.ms = Date.now() - started;
  console.log('[warm]', JSON.stringify(out));
  return { statusCode: 200, body: JSON.stringify(out) };
};
