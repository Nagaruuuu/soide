#!/usr/bin/env sh
# Backup an toÃ n SQLite Ä‘ang cháº¡y (khÃ´ng copy tháº³ng file trÃ¡nh rÃ¡ch WAL).
# Cháº¡y má»—i Ä‘Ãªm qua cron: 0 2 * * * /app/backend/scripts/backup-db.sh
set -eu
umask 077

DB_PATH="${DATABASE_PATH:-/data/soide.db}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"

if [ ! -f "$DB_PATH" ]; then
  echo "[backup] lá»—i: khÃ´ng tÃ¬m tháº¥y DB táº¡i $DB_PATH" >&2
  exit 1
fi

case "$BACKUP_DIR" in
  *"'"*)
    echo "[backup] lá»—i: BACKUP_DIR khÃ´ng Ä‘Æ°á»£c chá»©a dáº¥u nhÃ¡y Ä‘Æ¡n (')" >&2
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

# Giá»¯ 7 báº£n gáº§n nháº¥t Ä‘á»ƒ tiáº¿t kiá»‡m Ä‘Ä©a VPS
find "$BACKUP_DIR" -name "soide-*.db.gz" -type f -mtime +7 -delete
echo "[backup] ok -> $OUT.gz"
