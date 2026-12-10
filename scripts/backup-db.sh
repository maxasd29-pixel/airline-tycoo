#!/usr/bin/env bash
# Full logical backup of the game database (schema + all worlds) to ./backups/.
# Requires pg_dump 15+ and your database connection string:
#   Supabase dashboard -> Project Settings -> Database -> Connection string (URI, session pooler)
#   export SUPABASE_DB_URL='postgresql://postgres.xxxx:PASSWORD@aws-0-...pooler.supabase.com:5432/postgres'
# Keep the resulting files private: they contain every player's data.
set -euo pipefail
: "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL first}"
mkdir -p backups
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
pg_dump "$SUPABASE_DB_URL" --no-owner --no-privileges --schema=public --schema=game \
  --format=custom --file "backups/gat-$STAMP.dump"
echo "Wrote backups/gat-$STAMP.dump"
echo "Restore into an EMPTY database/project with:"
echo "  pg_restore --no-owner --no-privileges -d \"\$TARGET_DB_URL\" backups/gat-$STAMP.dump"
