#!/bin/bash
# Hosts with no permanent disk: a fresh container starts from the newest snapshot,
# or from demo data when there is none yet.
set -e
cd "$(dirname "$0")/.."
mkdir -p "$(dirname "$DB_FILE")" "$UPLOAD_DIR"
node -e "require('./src/services/snapshot').restore().then(r=>console.log('[snapshot] restore:',r)).catch(e=>{console.error('[snapshot] restore failed:',e.message);process.exit(0)})"
if [ ! -f "$DB_FILE" ]; then
  node src/db/reset.js >/dev/null 2>&1
  node -e "require('./src/services/settings').update({instapay_address:'demo-do-not-pay@instapay',instapay_name:'DEMO ONLY - لا تحوّل',wallet_provider:'محفظة تجريبية',wallet_number:'00000000000',wallet_name:'DEMO ONLY - لا تحوّل',transfer_note:'نسخة تجريبية: متحوّلش فلوس. البيانات دي وهمية.'},{adminId:1,ip:'local'})"
fi
exec node server.js
