# Testing

## Automated suites

| Command | What it runs | Needs |
|---|---|---|
| `npm test` | `tests/engine.test.ts`: great-circle geometry (known airport pairs, date-line continuity), catalog sanity, fares, range vs payload, consolidation rule, depreciation, levels, server-anchored clock. `tests/engine-parity.test.ts`: the TypeScript quote engine matches quotes produced by the real SQL engine (`tests/fixtures/sql-quotes.json`). `tests/balance.test.ts`: seeded economy simulations. | Node 20 |
| `npm run test:db` | Creates a throw-away PostgreSQL cluster, loads a minimal Supabase stand-in (roles, `auth.uid()`, realtime publication), applies **all migrations twice** (proving they're re-runnable), imports all 49,362 airports, and runs `supabase/tests/game_tests.sql` (65 assertions). It then regenerates the parity fixtures and prints an economy report. | PostgreSQL 15+ server binaries (`initdb`, `pg_ctl`, `psql`). Run as a non-root user. |
| GitHub Actions | `deploy.yml` runs `npm test` before every deploy. `database-tests.yml` runs `npm run test:db` on PostgreSQL 16 whenever `supabase/`, `scripts/` or data change. | none |

Both `npm test` (19 tests) and `npm run test:db` (all assertions, ending in `ALL DATABASE TESTS PASSED`) pass on the delivered code.

The React UI was smoke-tested in headless Chromium against a stand-in Supabase client fed with real data exported from the test database. Every page rendered without runtime errors, and dispatch and purchase sent correctly-shaped RPC calls. That harness isn't part of the repository: real end-to-end testing needs your Supabase project, so use the manual checklist below.

## The 23 required scenarios

| # | Scenario | Coverage |
|---|---|---|
| 1 | Two GitHub users join the same private world | **DB test** (create, invite code, pending, approve, reject) + manual M1 |
| 2 | Both operate simultaneously | **DB test** (both found airlines, both act) + manual M2 |
| 3 | Independent finances | **DB test** (starting cash, private finance rows) |
| 4 | Players cannot manipulate each other's private data | **DB test**: rival finances/ledger/flight economics invisible; direct UPDATE/INSERT denied; internal money functions not callable; cannot operate another airline's aircraft |
| 5 | Purchased aircraft remains after refresh | **DB test** (purchase is a committed row) + manual M3 |
| 6 | Aircraft in flight stays in flight after closing the browser | **DB test** (en-route state lives in the DB, completes via cron) + manual M4 |
| 7 | Flight finishing offline is processed | **DB test** ("flight completed while players were offline") |
| 8 | Revenue cannot be collected twice | **DB test** (second completion is a no-op; one revenue row; idempotent dispatch retry) |
| 9 | Scheduled flights continue offline | **DB test** (46 route flights completed during 4 offline hours) |
| 10 | No dispatch on incompatible routes | **DB test** (destination outside network rejected; level-locked aircraft rejected). Compatibility class and range are enforced in `dispatch_flight` / `create_flight` |
| 11 | Passenger and cargo capacity limits | **DB test** ("passenger capacity is enforced") |
| 12 | Range uses real airport coordinates | **Unit test** (known city-pair distances) + SQL `game.distance_km` on imported lat/lon; parity test |
| 13 | Airports merged without incorrect duplicates | Pipeline report (12 collapses, all listed with reasons; JFK/LGA/EWR distinct) + DB import count |
| 14 | Shared demand not double-counted | **DB test** (loaded jobs disappear from the shared market for the rival); scheduled demand split by share |
| 15 | Both players see synchronized public changes | Realtime subscriptions + manual M2 |
| 16 | Simultaneous marketplace purchases | **DB test** (second buyer of a listing rejected; row lock + sold check) |
| 17 | Network disconnections don't corrupt data | Transactions + `request_id` idempotency (**DB test**) + manual M5 |
| 18 | Financial transactions reconcile | **DB test** (cash = Σ ledger and last balance = cash for every airline, also after restore) |
| 19 | Updating the app preserves saves | **DB test** applies every migration twice over existing data; deploy workflow has no DB access |
| 20 | A backed-up world can be restored | **DB test** (export → delete → restore → counts and reconciliation equal → playable) |
| 21 | Changing the local clock cannot manipulate the game | By design: all timing is `game.now()` in the DB; **unit test** shows the client clock derives from the server anchor. Manual M6 |
| 22 | GitHub Pages deployment works | Manual M7 (needs your repository) |
| 23 | Hundreds of aircraft without slowdown | By design (static clustered airports, one map timer, server-side aggregation, bounded reconciliation). Manual M8 |

## Manual multiplayer acceptance checklist

Do these once with your friend after setup:

- **M1 – Joining:** You create a world. Your friend requests to join with the code and sees "awaiting approval". Before approval they can't open the world. After you approve, they can.
- **M2 – Simultaneous play:** Both of you are on the World Map. Each of you dispatches a flight. Within a few seconds each map shows the other's aircraft moving, and the activity feed and rankings update.
- **M3 – Refresh:** Buy a used aircraft, then press F5. It's still in Fleet (status *delivery*, then *idle*).
- **M4 – Offline flight:** Dispatch a flight of about 10 real minutes, close the browser, and wait 15 minutes. Open the site on your phone. The flight is complete, revenue appears once in Finance → Ledger, and the aircraft sits at the destination.
- **M5 – Network drop:** Turn Wi-Fi off. The header shows "Offline – actions paused" and the Dispatch button is disabled. Turn Wi-Fi back on: the banner clears and the data refreshes. Click Dispatch twice quickly: only one flight is created.
- **M6 – Clock:** Set your computer clock a day ahead and reload. The world time in the header and every countdown are unchanged.
- **M7 – Pages:** The site works at `https://YOURNAME.github.io/REPO/` from a fresh browser profile, and sign-in returns you to the game.
- **M8 – Scale:** After the network grows (or by adding test aircraft in a development project), the map stays smooth with hundreds of aircraft. If it doesn't, turn off "Aircraft & flight paths" or the heatmaps and report it.
- **M9 – Scheduled routes offline:** At level 3, create a route, close the game for a few hours, and return. Routes → flights (7 days) has increased, and a "Welcome back" notification appears only if you were away longer than the offline limit.
