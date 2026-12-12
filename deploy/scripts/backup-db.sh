#!/usr/bin/env bash
# Nightly Postgres dump, kept for 14 days. Run from cron on the server:
#   15 2 * * * /opt/sfdh/backup-db.sh >> /opt/sfdh/backups/backup.log 2>&1
# Copy /opt/sfdh/backups off the server as well; a dump on the same disk does not survive losing the VPS.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p backups
file="backups/sfdh-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U sfdh sfdh | gzip > "$file"
find backups -name 'sfdh-*.sql.gz' -mtime +14 -delete
echo "Wrote $file"
