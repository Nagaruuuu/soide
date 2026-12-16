#!/usr/bin/env sh
# Backup an toàn SQLite đang chạy (không copy thẳng file tránh rách WAL).
# Chạy mỗi đêm qua cron: 0 2 * * * /app/backend/scripts/backup-db.sh
set -eu
umask 077

DB_PATH="${DATABASE_PATH:-/data/soide.db}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"

if [ ! -f "$DB_PATH" ]; then
  echo "[backup] lỗi: không tìm thấy DB tại $DB_PATH" >&2
  exit 1
fi

case "$BACKUP_DIR" in
  *"'"*)
    echo "[backup] lỗi: BACKUP_DIR không được chứa dấu nháy đơn (')" >&2
    exit 1
    ;;
esac

mkdir -p "$BACKUP_DIR"

STAMP="$(date -u +%Y%m%d-%H%M%S)"
OUT="$BACKUP_DIR/soide-$STAMP.db"
trap 'rm -f "$OUT"' EXIT INT TERM

sqlite3 -cmd ".timeout 10000" "$DB_PATH" ".backup '$OUT'"
gzip -f "$OUT"
trap - EXIT INT TERM

# Giữ 7 bản gần nhất để tiết kiệm đĩa VPS
find "$BACKUP_DIR" -name "soide-*.db.gz" -type f -mtime +7 -delete
echo "[backup] ok -> $OUT.gz"
