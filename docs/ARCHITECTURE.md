# Architecture

```
 Browser (GitHub Pages, static)                     Supabase
 ┌───────────────────────────────┐   HTTPS/JWT   ┌─────────────────────────────────────────┐
 │ React UI  ── reads ──────────────────────────▶│ PostgREST  ─▶ tables (RLS: SELECT only)  │
 │           ── rpc('dispatch_flight') ─────────▶│            ─▶ public.* SECURITY DEFINER  │
 │ MapLibre (positions computed from timestamps) │                functions ─▶ game.* engine │
 │ Realtime subscription ◀───────────────────────│ Realtime (postgres_changes, RLS-filtered)│
 │ static airport JSON (cached)                  │ pg_cron: game.cron_tick() every minute   │
 └───────────────────────────────┘               └─────────────────────────────────────────┘
```

## Trust model

- **Clients can only read.** RLS is enabled on every table. `anon` and `authenticated` have no INSERT/UPDATE/DELETE grants (the one exception is a player's own `profiles.display_name`).
- **Every write is a `public.*` RPC** (`SECURITY DEFINER`, `search_path` pinned). Each one checks `auth.uid()`, world membership, the airline permission (`dispatch`, `fleet`, `routes`, `finance`, `admin`) and the game rules, then commits in one transaction.
- **Internal functions live in schema `game`.** That schema isn't exposed by the API, and EXECUTE is revoked from API roles, so `game.post_ledger` (money) or `game.complete_flight` can't be called by players. A test checks this.
- **Private vs public:** airlines, aircraft, flights (route, times, load), routes, stations, jobs and the activity feed are visible to world members. Finances, ledger, per-flight economics (`flight_financials`), per-aircraft economics, loans, leases, notifications and daily stats are visible only to members of that airline. Realtime applies the same RLS for each subscriber.
- **Membership:** joining with an invite code creates a *pending* membership. Until the world owner approves it, RLS shows the user nothing and every RPC rejects them.

## Time

- `game.now()` (the database clock) is the only time source. The browser's clock is never used for game logic: changing the computer clock changes nothing.
- World clock: `game_time = game_epoch + (real_now − real_epoch) × sim_speed`. Changing the speed re-anchors both epochs, so game time never jumps.
- The browser asks `sync_world` for the server time and animates between syncs with `performance.now()` (monotonic), for display only.
- `game.clock.offset_seconds` exists only so automated tests can fast-forward. API roles can't access it.

## Flights

- `dispatch_flight` locks the aircraft row and the job rows (`FOR UPDATE`), validates status, turnaround, maintenance, destination access, aircraft compatibility class, seat and cargo capacity, and range for the actual load. It then inserts the flight with `depart_at` and `arrive_at`, charges the operating costs (fuel, crew, maintenance reserve, landing, handling) as ledger rows, and moves the jobs to `in_flight`.
- A partial unique index (`flights_one_enroute_per_aircraft`) makes it impossible for an aircraft to have two flights in the air, even under a race.
- Positions are never stored. The map interpolates along the great circle from the two timestamps once per second (one timer for all aircraft).

## Reconciliation (offline play)

`game.process_world(world)` runs:

1. from **pg_cron every minute** (`game.cron_tick`), and
2. lazily at the start of `sync_world` and of every action (so the game still works without pg_cron).

An advisory lock ensures one reconciler per world at a time. Each pass:

1. Completes every flight with `arrive_at ≤ now` in arrival order (`UPDATE … WHERE status='enroute' … RETURNING`). Only one caller can win, and revenue is posted with an idempotency key such as `flight:<id>:pax`.
2. Releases aircraft whose maintenance or delivery has finished.
3. Runs **scheduled routes**: for each route aircraft it completes the current leg, then departs the next leg at `max(available_at, route created, frequency cap)`, even if that time is in the past. The loop repeats until the next departure lies beyond the airline's **horizon**, so all flights that should have happened while everyone was away are generated in order (not just the first).
4. Charges periodic costs: daily administration and insurance, monthly loan and lease payments. These are keyed by game day or payment number, so they are never charged twice.
5. Refreshes the used-aircraft market.

**Horizon / offline limit.** `horizon = min(now, last_seen_at + offline_limit_hours)`. Beyond that point an airline is dormant: no departures, no overheads, no loan or lease payments. When a player returns, `touch_airline` shifts their schedules forward by the dormant gap, so the gap is never simulated or charged. Flights already in the air always complete. Each pass has a work budget (400–600 events); `more_pending` signals that another pass is needed, which the next minute's cron provides.

## Money

- Integer cents (`bigint`) everywhere. No floating-point money.
- `ledger_entries` is the only way cash changes (`game.post_ledger`). Each row stores the signed amount, the running balance and a unique `idempotency_key`. The test suite checks that `cash = Σ ledger` and that the last balance equals cash, for every airline.
- Kinds: `revenue`, `opex`, `capex` (aircraft purchases: cash becomes an asset, not an expense; no depreciation is charged on top, so nothing is double counted), `financing` (loan draw and principal), `asset_sale`, `equity` (founding capital).
- Client retries are idempotent: actions carry a `request_id` stored in `action_log`, so a double click, refresh or network retry returns the original result.

## Demand

- **Spot market (manual dispatch):** jobs are generated per airport per game hour ("slot") on first look, persisted immediately (`market_demand.last_slot`), capped per airport tier, and shared by every airline. Reloading can't re-roll them. Loading a job locks it, so two airlines can't take the same passengers.
- **Scheduled market:** a gravity model gives daily one-way demand per airport pair, with day-of-week and season factors. Every active route on the pair (either direction, any airline) gets a share based on its capacity, fare attractiveness and reputation, so a second airline on a route really does take passengers from the first.

## Performance

- 49,362 airports live in the database (indexed by code, lat/lon, trigram name and city search). The browser gets a ~380 KB cached JSON of the 4,139 scheduled-service airports (clustered on the map), plus 10°×10° tiles of small airfields that load only for the current viewport at zoom ≥ 5.5.
- Realtime: one channel per world, filtered by `world_id`. Changes trigger debounced refetches of the affected slice.
- No per-aircraft browser timers: one map tick per second, plus one timeout for the next own arrival.
- Reports (P&L by category, route and airport profitability, rankings) are aggregated on the server.

## Schema overview

Players and worlds: `profiles`, `worlds`, `world_settings` (all balance values), `world_members`, `airlines`, `airline_members` (co-op permissions).
Economy: `airline_finances`, `ledger_entries`, `daily_stats`, `loans`, `leases`, `action_log`.
Geography: `airports`, `airport_access`, `airport_facilities` (Phase 3).
Fleet: `aircraft_models`, `market_listings`, `aircraft`, `aircraft_financials`, `aircraft_history`, `maintenance_records`.
Operations: `routes`, `flights` (+ views `active_flights`, `completed_flights`), `flight_financials`, `jobs` (+ views `passenger_jobs`, `cargo_jobs`), `flight_manifest` (+ views `passenger_manifests`, `cargo_manifests`), `market_demand`.
Social and bookkeeping: `world_activity`, `chat_messages`, `notifications`, `achievements`, `airline_agreements` (Phase 4), `world_events` (Phase 5), `simulation_events`, `simulation_checkpoints`, `schema_migrations_app`.

## Not built yet (by design)

Hub, base and gate mechanics, cabin classes, short-term leases, agreements between players, AI airlines, world events and weather. The tables for agreements, events and facilities exist so these can be added later without destructive migrations. The UI labels each one "Phase N – not built yet".
