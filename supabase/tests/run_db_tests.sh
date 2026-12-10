#!/usr/bin/env bash
# Spins up a throw-away PostgreSQL cluster, applies the Supabase stub + every
# migration (twice, to prove they are re-runnable), imports the processed airport
# data and runs the multiplayer/persistence/economy test scenarios.
#
# Requirements: PostgreSQL 15+ server binaries (initdb, pg_ctl) and psql on PATH
# (or PG_BIN=/usr/lib/postgresql/16/bin). Usage: bash supabase/tests/run_db_tests.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG_BIN="${PG_BIN:-$(dirname "$(command -v initdb || ls /usr/lib/postgresql/*/bin/initdb | tail -1)")}"
TMP="$(mktemp -d)"
PORT="${PGTEST_PORT:-55432}"
cleanup() { "$PG_BIN/pg_ctl" -D "$TMP/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$TMP"; }
trap cleanup EXIT

"$PG_BIN/initdb" -D "$TMP/data" -U postgres --auth=trust >/dev/null
"$PG_BIN/pg_ctl" -D "$TMP/data" -o "-p $PORT -k $TMP -c listen_addresses=''" -l "$TMP/log" start >/dev/null
PSQL=(psql -h "$TMP" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q -X)
"${PSQL[@]}" -c "create database gat" >/dev/null
DB=("${PSQL[@]}" -d gat)

PGOPTIONS="-c client_min_messages=warning" "${DB[@]}" -f "$ROOT/supabase/tests/supabase_stub.sql"
for pass in 1 2; do
  for f in "$ROOT"/supabase/migrations/*.sql; do PGOPTIONS="-c client_min_messages=warning" "${DB[@]}" -f "$f" >/dev/null; done
  echo "migrations applied (pass $pass)"
done
"${DB[@]}" -c "\copy public.airports from '$ROOT/data/processed/airports.csv' with (format csv, header true)"
echo "airports imported: $("${DB[@]}" -tA -c 'select count(*) from public.airports')"

"${DB[@]}" -f "$ROOT/supabase/tests/game_tests.sql" || { [ -n "${DEBUG_SQL:-}" ] && "${DB[@]}" -f "$DEBUG_SQL"; exit 1; }
mkdir -p "$ROOT/tests/fixtures"
"${DB[@]}" -tA -f "$ROOT/supabase/tests/quote_fixtures.sql" > "$ROOT/tests/fixtures/sql-quotes.json"
echo "wrote tests/fixtures/sql-quotes.json for the TypeScript parity test"
"${DB[@]}" -f "$ROOT/supabase/tests/economy_report.sql"
# Optional hook used by maintainers to extract extra data after the tests
if [ -n "${EXTRA_SQL:-}" ]; then "${DB[@]}" -tA -f "$EXTRA_SQL" > "${EXTRA_OUT:-/dev/stdout}"; fi
