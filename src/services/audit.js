'use strict';
const { db } = require('../db');

/** Append-only record of admin and system actions that change data. */
function log({ actorType = 'system', actorId = null, action, entity = null, entityId = null, meta = null, ip = null }) {
  try {
    db.prepare(`INSERT INTO audit_log (actor_type, actor_id, action, entity, entity_id, meta, ip)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      actorType, actorId, action, entity, entityId == null ? null : String(entityId),
      meta ? JSON.stringify(meta) : null, ip,
    );
  } catch (err) {
    console.error('[audit] failed to write entry', err.message);
  }
}

function recent(limit = 20) {
  return db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
}

module.exports = { log, recent };
