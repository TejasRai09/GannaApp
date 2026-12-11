#!/usr/bin/env bash
# Validate a backup in a disposable database on the connected MySQL server.
set -euo pipefail
DUMP=${1:?Supply the backup to verify}
gzip -t "$DUMP"
SCRATCH="ganna_restore_$(date +%s)_$$"
RESTORE_USER="restore_$$"
umask 077
CLIENT_CONF=$(mktemp)
cleanup() {
  sudo -n mysql --execute="DROP USER IF EXISTS '$RESTORE_USER'@'localhost'; DROP DATABASE IF EXISTS \`$SCRATCH\`"
  rm -f -- "$CLIENT_CONF"
}
trap cleanup EXIT
RESTORE_PASSWORD=$(openssl rand -hex 24)
printf '[client]\nuser=%s\npassword=%s\n' "$RESTORE_USER" "$RESTORE_PASSWORD" > "$CLIENT_CONF"
sudo -n mysql <<SQL
CREATE DATABASE \`$SCRATCH\`;
CREATE USER '$RESTORE_USER'@'localhost' IDENTIFIED BY '$RESTORE_PASSWORD';
GRANT ALL ON \`$SCRATCH\`.* TO '$RESTORE_USER'@'localhost';
SQL
gzip -dc "$DUMP" | mysql --defaults-extra-file="$CLIENT_CONF" "$SCRATCH"
sudo -n mysql --batch "$SCRATCH" <<'SQL'
SELECT 'organizations' AS verified_table, COUNT(*) AS restored_rows FROM organizations
UNION ALL SELECT 'uploaded files', COUNT(*) FROM org_data_files
UNION ALL SELECT 'calculation runs', COUNT(*) FROM calculation_runs
UNION ALL SELECT 'issued forecast rows', COUNT(*) FROM indent_ledger;
SQL
