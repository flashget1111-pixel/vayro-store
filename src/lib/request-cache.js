'use strict';
/**
 * A very small in-process cache for data that changes rarely and is read on every page.
 *
 * The store runs on a serverless host where each warm copy serves many requests, and each
 * page was paying a round trip to Frankfurt for the shop settings and the nav categories.
 * Writes that change either one call invalidate(), so an admin edit is visible on the next
 * request instead of after a timeout.
 */
const entries = new Map();

async function cached(key, ttlMs, loader) {
  const now = Date.now();
  const hit = entries.get(key);
  if (hit && hit.expires > now) return hit.value;
  const value = await loader();
  entries.set(key, { value, expires: now + ttlMs });
  return value;
}

function invalidate(key) {
  if (key === undefined) entries.clear();
  else entries.delete(key);
}

module.exports = { cached, invalidate };
