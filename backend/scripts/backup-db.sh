#!/usr/bin/env sh
# Backup an toàn SQLite đang chạy (không copy thẳng file tránh rách WAL).
# Chạy mỗi đêm qua cron: 0 2 * * * /app/backup-db.sh
set -eu

DB_PATH="${DATABASE_PATH:-./backend/data/soide.db}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
mkdir -p "$BACKUP_DIR"

STAMP="$(date -u +%Y%m%d-%H%M%S)"
OUT="$BACKUP_DIR/soide-$STAMP.db"

sqlite3 "$DB_PATH" ".backup '$OUT'"
gzip -f "$OUT"

# Giữ 7 bản gần nhất để tiết kiệm đĩa VPS
find "$BACKUP_DIR" -name "soide-*.db.gz" -type f -mtime +7 -delete
echo "[backup] ok -> $OUT.gz"
