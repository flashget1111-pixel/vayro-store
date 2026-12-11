'use strict';
const { run, all } = require('../db');

/** Append-only record of admin and system actions that change data. */
async function log({ actorType = 'system', actorId = null, action, entity = null, entityId = null, meta = null, ip = null }) {
  try {
    await run(`INSERT INTO audit_log (actor_type, actor_id, action, entity, entity_id, meta, ip)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, [
      actorType, actorId, action, entity, entityId == null ? null : String(entityId),
      meta ? JSON.stringify(meta) : null, ip,
    ]);
  } catch (err) {
    console.error('[audit] failed to write entry', err.message);
  }
}

async function recent(limit = 20) {
  return all('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?', [limit]);
}

module.exports = { log, recent };
