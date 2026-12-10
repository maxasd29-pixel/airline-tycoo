# Global Airline Tycoon

A persistent, multiplayer airline-management web game for a small private group of friends. It plays like Pocket Planes at the start and grows into a real network business: real airports from your two CSV files, 82 real aircraft variants, finite shared demand, and flights that keep operating on the server while everyone is offline.

- **Frontend:** React 18 + TypeScript + Vite + MapLibre GL, hosted on GitHub Pages
- **Backend:** Supabase (PostgreSQL, Auth with GitHub, Realtime, pg_cron). All game logic that touches money, aircraft, flights or demand runs as validated PostgreSQL functions.
- **No game progress in localStorage:** the browser only remembers the light/dark theme.

> New here? Follow **[docs/SETUP.md](docs/SETUP.md)**. It's a step-by-step guide from an empty GitHub account to two friends playing in the same world.

---

## What is built (honest status)

| Area | Status |
|---|---|
| Private worlds, invite codes, owner approval, GitHub sign-in | ✅ Working (Phase 1) |
| Row-level security; every game action is a server-side transaction | ✅ Working (Phase 1) |
| Unified airport database (both CSVs), clustered map, viewport loading of small airfields | ✅ Working (Phase 1) |
| Persistent saves, server clock, idempotent ledger, offline completion of flights | ✅ Working (Phase 1–2) |
| Starter fleet, marketplace (new / unique used listings / operating lease), sell / return | ✅ Working (Phase 2) |
| Shared passenger & cargo jobs, manual dispatch, connections, 25 % consolidation bonus | ✅ Working (Phase 2) |
| Scheduled routes that fly automatically (also offline) with a shared, competitive market | ✅ Working (Phase 3, early) |
| Maintenance checks & grounding, loans, route analysis & discovery, reports, rankings, chat, core achievements | ✅ Working (Phase 3–5, early) |
| Co-operative mode (several accounts run one airline with permissions) | ✅ Working (basic) |
| Cabin classes & reconfiguration, interior upgrades, ACMI (wet) short-term leases | ✅ Working (Phase 3) |
| Hubs / maintenance bases / gates | ⏳ Not built yet (Phase 3) |
| Codeshares, alliances, trades between players, AI airlines | ⏳ Not built yet (Phase 4) |
| World events, weather, cargo contracts, livery designer | ⏳ Not built yet (Phase 5) |

Unbuilt features are labelled "Phase N – not built yet" in the UI. The game never shows a button that pretends to work. See [docs/TESTING.md](docs/TESTING.md) for how each of the 23 required test scenarios is covered.

---

## Repository layout

```
├─ .github/workflows/
│  ├─ deploy.yml                 # test + build + publish to GitHub Pages (never touches the DB)
│  └─ database-tests.yml         # runs all migrations + game tests on a throw-away PostgreSQL 16
├─ data/
│  ├─ raw/airports.csv           # your File A (86,502 rows)
│  ├─ raw/airports (1).csv       # your File B (4,031 rows)
│  └─ processed/                 # generated: airports.csv, import_report.md, ambiguous_matches.csv, duplicates_removed.csv
├─ public/data/                  # generated map payloads: airports-network.json + ga/<lat>_<lon>.json tiles
├─ scripts/
│  ├─ airports/build_airports.py # reproducible airport merge pipeline (Python stdlib only)
│  ├─ airports/hub_overrides.csv # curated tier 5–6 list (gameplay classification)
│  ├─ aircraft/aircraft_catalog.py  # aircraft source of truth -> src/data/aircraft.json + SQL seed
│  ├─ import-airports.mjs        # uploads processed airports to Supabase (run locally with the secret key)
│  └─ backup-db.sh               # pg_dump of the whole game database
├─ supabase/
│  ├─ migrations/                # schema, RLS, engine, processor, RPCs, reports, aircraft seed, cron/realtime
│  └─ tests/                     # local-Postgres test harness, scenarios, Supabase stub, quote fixtures
├─ src/
│  ├─ engine/                    # shared game math (great circle, quotes, clock) – mirrored in SQL
│  ├─ lib/ state/ components/    # Supabase client, router, airport cache, game state + realtime, UI kit, SVG aircraft art
│  └─ pages/                     # Dashboard, World Map, Dispatch, Fleet, Market, Airports, Routes, Finance, Analytics, Multiplayer, HQ, Settings
├─ tests/                        # engine, SQL↔TS parity and balance tests (node:test via tsx)
└─ docs/                         # SETUP, ARCHITECTURE, DATA, GAMEPLAY, BACKUP_AND_RESTORE, TESTING
```

## Quick commands

```bash
npm install                 # once
npm run dev                 # local dev server (needs .env.local, see .env.example)
npm test                    # engine + SQL parity + balance tests
npm run test:db             # full database test suite on a temporary local PostgreSQL 15+ (no Supabase needed)
npm run build               # production build into dist/
npm run data:airports       # rebuild the merged airport data from data/raw/*.csv
npm run data:aircraft       # regenerate aircraft JSON + SQL seed from the catalog
npm run import:airports     # upload data/processed/airports.csv to Supabase (secret key, your computer only)
```

## Dependencies

| Package | Version | Why |
|---|---|---|
| react, react-dom | ^18.3 | UI |
| @supabase/supabase-js | ^2.45 | Auth (GitHub OAuth, PKCE), PostgREST, RPC, Realtime |
| maplibre-gl | ^4.7 | WebGL world map, clustering, heatmaps (no API key needed) |
| vite, @vitejs/plugin-react | ^5.4 / ^4.3 | Build & dev server |
| typescript, @types/* | ^5.6 | Types |
| tsx | ^4.19 | Runs the TypeScript tests with Node's built-in test runner |

Server side: PostgreSQL 15+ extensions `pg_trgm`, `pgcrypto`, and optionally `pg_cron` (all available on Supabase). Python 3.9+ standard library for the data scripts. The background map comes from OpenFreeMap (free, no API key; © OpenMapTiles, data © OpenStreetMap contributors, attribution shown on the map). If it is ever unreachable the game keeps working: only the background disappears.

## Configuration: what is public, what is secret

| Value | Where | Public? |
|---|---|---|
| `VITE_SUPABASE_URL` | GitHub repository **variable**, `.env.local` | ✅ Public (it ships in the website) |
| `VITE_SUPABASE_PUBLISHABLE_KEY` (or legacy anon key) | GitHub repository **variable**, `.env.local` | ✅ Public by design: it can only do what row-level security and the game functions allow |
| Supabase **secret** key (`sb_secret_…`, legacy `service_role`) | Only in your terminal when running `scripts/import-airports.mjs` | ❌ **Secret**: bypasses all security |
| Database password / connection string | Only in your terminal for `psql` / `pg_dump` | ❌ **Secret** |
| GitHub OAuth app client secret | Only in Supabase → Authentication → Providers → GitHub | ❌ **Secret** |

The frontend code never contains a secret. The deploy workflow only receives the two public values.

## How saving and offline play work (short version)

- Every action calls a PostgreSQL function that validates it and commits it in one transaction. There is no client-side "save".
- Times come from the database clock. Flight positions on the map are *calculated* from each flight's departure and arrival timestamps, so nothing is written per frame.
- Arrived flights are completed by `pg_cron` every minute, or lazily when anyone opens the game. Completion is idempotent: a flight can never pay twice.
- Scheduled routes keep flying while you're away, for up to the world's **offline limit** (default 48 real hours after your last visit). After that your airline pauses (no flights, no costs) until you return. The limit is shown in the game and is configurable per world.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Data provenance and real-vs-simulated values: [docs/DATA.md](docs/DATA.md). Rules and formulas: [docs/GAMEPLAY.md](docs/GAMEPLAY.md).

## Updating the game later without losing progress

1. Change code and push to `main`. The Pages workflow rebuilds the website and never touches the database.
2. If a change needs database changes, add a **new** migration file (never edit an applied one) using additive SQL (`create … if not exists`, `alter table … add column if not exists`, `create or replace function`). Apply it from the SQL editor or with `supabase db push`.
3. There is no seed/reset script in this project. The aircraft seed is an UPSERT and the airport import is an UPSERT. Neither deletes anything.
