-- =============================================================================
-- Database acceptance tests (run by supabase/tests/run_db_tests.sh)
-- Covers: membership & privacy, RLS write protection, airline creation, job
-- generation, dispatch validation, idempotency, offline completion, scheduled
-- routes, offline limit, marketplace races, ledger reconciliation, export/restore.
-- =============================================================================
\set ON_ERROR_STOP 1
create schema if not exists test;
create table if not exists test.vars (k text primary key, v text);
grant usage on schema test to authenticated;
grant all on test.vars to authenticated;

create or replace function test.set(k text, v text) returns void language sql as $$
  insert into test.vars values (k, v) on conflict (k) do update set v = excluded.v $$;
create or replace function test.get(k text) returns text language sql stable as $$ select v from test.vars where vars.k = get.k $$;
create or replace function test.as_user(k text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', test.get(k), false) $$;
create or replace function test.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'TEST FAILED: %', msg; end if;
  raise notice 'ok - %', msg;
end $$;
create or replace function test.fails(sql text, pattern text, msg text) returns void language plpgsql as $$
begin
  begin
    execute sql;
  exception when others then
    if sqlerrm ~* pattern then raise notice 'ok - % (rejected: %)', msg, left(sqlerrm, 90); return; end if;
    raise exception 'TEST FAILED: % - wrong error: %', msg, sqlerrm;
  end;
  raise exception 'TEST FAILED: % - statement succeeded but should have failed', msg;
end $$;
create or replace function test.advance(p_seconds bigint) returns void language sql as $$
  update game.clock set offset_seconds = offset_seconds + p_seconds where id $$;
grant execute on all functions in schema test to authenticated;
set client_min_messages = notice;

-- users ----------------------------------------------------------------------
select test.set('alice', gen_random_uuid()::text), test.set('bob', gen_random_uuid()::text), test.set('carol', gen_random_uuid()::text);
insert into auth.users (id, raw_user_meta_data) values
  (test.get('alice')::uuid, '{"user_name":"alice-gh","full_name":"Alice"}'),
  (test.get('bob')::uuid, '{"user_name":"bob-gh","full_name":"Bob"}'),
  (test.get('carol')::uuid, '{"user_name":"carol-gh"}');
select test.ok((select count(*) from public.profiles) = 3, 'GitHub sign-up creates profiles');
select test.set('gsp', (select id::text from public.airports where iata = 'GSP'));
select test.set('avl', (select id::text from public.airports where iata = 'AVL'));
select test.set('clt', (select id::text from public.airports where iata = 'CLT'));

-- 1. private world creation & invitations -----------------------------------
set role authenticated;
select test.as_user('alice');
select test.set('world', public.create_world('Friends Sky', '{"sim_speed": 12}'::jsonb)::text);
select test.set('code', (select invite_code from public.worlds where id = test.get('world')::uuid));
select test.ok(test.get('code') is not null and length(test.get('code')) = 8, 'world created with invite code');

select test.as_user('bob');
select test.ok((select count(*) from public.worlds where id = test.get('world')::uuid) = 0, 'non-member cannot read world');
select test.ok((public.request_join_world(test.get('code'))->>'status') = 'pending', 'join request is pending until approved');
select test.fails($$select * from public.get_airport_jobs(test.get('world')::uuid, test.get('gsp')::bigint)$$, 'not_a_member', 'pending member cannot play');
select test.fails($$select public.decide_membership(test.get('world')::uuid, test.get('bob')::uuid, 'approved')$$, 'only_world_owner', 'members cannot approve themselves');
select test.fails($$select public.request_join_world('ZZZZZZZZ')$$, 'invalid_invite_code', 'random codes are rejected');

select test.as_user('carol');
select public.request_join_world(test.get('code'));

select test.as_user('alice');
select test.ok((select count(*) from public.pending_requests(test.get('world')::uuid)) = 2, 'owner sees two pending requests');
select public.decide_membership(test.get('world')::uuid, test.get('bob')::uuid, 'approved');
select public.decide_membership(test.get('world')::uuid, test.get('carol')::uuid, 'rejected');

select test.as_user('carol');
select test.ok((select count(*) from public.airlines) = 0 and (select count(*) from public.worlds) = 0, 'rejected user sees nothing');

-- 2. airlines -------------------------------------------------------------------
select test.as_user('alice');
select test.fails($$select public.create_airline(test.get('world')::uuid, 'Too Big', 'TB', '#ff0000', '#000000', null, test.get('clt')::bigint, 'north_america', 'grand_caravan')$$,
  'invalid_headquarters', 'megahub/international hub cannot be a starter HQ');
select test.set('a_air', public.create_airline(test.get('world')::uuid, 'Piedmont Skies', 'PDS', '#38bdf8', '#0f172a',
  '{"shape":"shield","glyph":"star"}', test.get('gsp')::bigint, 'north_america', 'grand_caravan')::text);
select test.fails($$select public.create_airline(test.get('world')::uuid, 'Second', 'SEC', '#ff0000', '#000000', null, test.get('gsp')::bigint, 'north_america', 'grand_caravan')$$,
  'already_has_airline', 'one airline per player in competitive mode');

select test.as_user('bob');
select test.fails($$select public.create_airline(test.get('world')::uuid, 'Copycat', 'PDS', '#ff0000', '#000000', null, test.get('avl')::bigint, 'north_america', 'king_air')$$,
  'taken', 'airline codes are unique per world');
select test.set('b_air', public.create_airline(test.get('world')::uuid, 'Blue Ridge Air', 'BRA', '#f97316', '#111827',
  null, test.get('avl')::bigint, 'north_america', 'king_air')::text);

reset role;
select test.ok((select cash_cents from public.airline_finances where airline_id = test.get('a_air')::uuid) = 200000000, 'starting cash $2,000,000');
select test.ok((select count(*) from public.aircraft where airline_id = test.get('a_air')::uuid) = 2, 'starter fleet of two aircraft');
select test.ok((select count(*) from public.airport_access where airline_id = test.get('a_air')::uuid) between 2 and 5, 'HQ plus nearby stations unlocked');
set role authenticated;

-- 3. privacy & write protection ------------------------------------------------
select test.as_user('bob');
select test.ok((select count(*) from public.airlines where world_id = test.get('world')::uuid) = 2, 'both airlines are publicly visible in the world');
select test.ok((select count(*) from public.airline_finances where airline_id = test.get('a_air')::uuid) = 0, 'rival finances are private');
select test.ok((select count(*) from public.ledger_entries where airline_id = test.get('a_air')::uuid) = 0, 'rival ledger is private');
select test.ok((select count(*) from public.airline_finances where airline_id = test.get('b_air')::uuid) = 1, 'own finances are readable');
select test.fails($$update public.airline_finances set cash_cents = 999999999999 where airline_id = test.get('b_air')::uuid$$, 'permission denied', 'cannot edit own cash');
select test.fails($$insert into public.aircraft (world_id, airline_id, model_id, registration, ownership, seats, cargo_kg, built_year) values (test.get('world')::uuid, test.get('b_air')::uuid, 'a388', 'FREE1', 'owned', 525, 0, 2020)$$, 'permission denied', 'cannot award self an aircraft');
select test.fails($$update public.flights set status = 'completed'$$, 'permission denied', 'cannot mark flights complete');
select test.fails($$select game.post_ledger(test.get('b_air')::uuid, 100000000, 'x', 'revenue', 'hack')$$, 'permission denied', 'internal money functions are not callable');
select test.fails($$select public.dispatch_flight(test.get('a_air')::uuid, (select id from public.aircraft where airline_id = test.get('a_air')::uuid limit 1), test.get('avl')::bigint, '{}', gen_random_uuid())$$,
  'not_authorized', 'cannot operate another player''s aircraft');

-- 4. jobs & manual dispatch ----------------------------------------------------------
select test.as_user('alice');
select test.set('jobs_n', (select count(*)::text from public.get_airport_jobs(test.get('world')::uuid, test.get('gsp')::bigint)));
select test.ok(test.get('jobs_n')::int > 0, 'jobs generated at HQ: ' || test.get('jobs_n'));
select test.ok((select count(*) from public.get_airport_jobs(test.get('world')::uuid, test.get('gsp')::bigint))::text = test.get('jobs_n'),
  'reloading does not regenerate jobs');
reset role;
select test.set('ac1', (select id::text from public.aircraft where airline_id = test.get('a_air')::uuid order by registration limit 1));
select test.set('ac2', (select id::text from public.aircraft where airline_id = test.get('a_air')::uuid order by registration desc limit 1));
select test.set('dest', (select airport_id::text from public.airport_access where airline_id = test.get('a_air')::uuid and airport_id <> test.get('gsp')::bigint
  order by game.airport_distance(test.get('gsp')::bigint, airport_id) limit 1));
-- pick a load that fits a Grand Caravan (12 seats, 450 kg)
with j as (select id, kind, quantity, weight_kg,
                  sum(quantity) over (order by id) cq, sum(weight_kg) over (order by id) cw
             from public.jobs where world_id = test.get('world')::uuid and current_airport_id = test.get('gsp')::bigint and status = 'available')
select test.set('load', (select coalesce(array_agg(id)::text, '{}') from j where cq <= 12 and cw <= 450));
select test.set('overload', (select array_agg(id)::text from (select id from public.jobs where world_id = test.get('world')::uuid
   and current_airport_id = test.get('gsp')::bigint and status = 'available' and kind = 'pax' order by quantity desc limit 30) x));
select test.set('cash0', (select cash_cents::text from public.airline_finances where airline_id = test.get('a_air')::uuid));
set role authenticated;
select test.as_user('alice');
select test.fails($$select public.dispatch_flight(test.get('a_air')::uuid, test.get('ac1')::uuid, test.get('dest')::bigint, test.get('overload')::bigint[], gen_random_uuid())$$,
  'capacity_exceeded', 'passenger capacity is enforced');
select test.fails($$select public.dispatch_flight(test.get('a_air')::uuid, test.get('ac1')::uuid, test.get('clt')::bigint, '{}', gen_random_uuid())$$,
  'not_in_network', 'cannot fly to airports outside the network');
select test.set('req', gen_random_uuid()::text);
select test.set('flight', (public.dispatch_flight(test.get('a_air')::uuid, test.get('ac1')::uuid, test.get('dest')::bigint,
  test.get('load')::bigint[], test.get('req')::uuid)->>'flight_id'));
select test.ok((public.dispatch_flight(test.get('a_air')::uuid, test.get('ac1')::uuid, test.get('dest')::bigint,
  test.get('load')::bigint[], test.get('req')::uuid)->>'flight_id') = test.get('flight'), 'retrying the same request is idempotent');
select test.fails($$select public.dispatch_flight(test.get('a_air')::uuid, test.get('ac1')::uuid, test.get('dest')::bigint, '{}', gen_random_uuid())$$,
  'not_available', 'aircraft cannot be dispatched twice');
select test.ok((select count(*) from public.flights where aircraft_id = test.get('ac1')::uuid) = 1, 'exactly one flight created');

select test.as_user('bob');
select test.ok((select count(*) from public.flights where id = test.get('flight')::uuid) = 1, 'rival sees the flight (public movement)');
select test.ok((select count(*) from public.flight_financials where flight_id = test.get('flight')::uuid) = 0, 'rival cannot see flight economics');
select test.ok((select count(*) from public.get_airport_jobs(test.get('world')::uuid, test.get('gsp')::bigint) j
  where j.id = any(test.get('load')::bigint[])) = 0, 'loaded jobs disappear from the shared market (no double consumption)');
reset role;

select test.ok((select cash_cents from public.airline_finances where airline_id = test.get('a_air')::uuid)
  = test.get('cash0')::bigint - (select expected_cost_cents from public.flight_financials where flight_id = test.get('flight')::uuid),
  'operating costs charged at departure');

-- 5. offline completion ---------------------------------------------------------
select test.ok((select status from public.flights where id = test.get('flight')::uuid) = 'enroute', 'flight still en route before arrival');
select test.advance(3600);   -- one real hour passes with nobody online
select game.cron_tick();      -- scheduled backend processing (pg_cron in production)
select test.ok((select status from public.flights where id = test.get('flight')::uuid) = 'completed', 'flight completed while players were offline');
select test.ok(not game.complete_flight(test.get('flight')::uuid), 'second completion attempt is a no-op');
select test.ok((select count(*) from public.ledger_entries where ref_id = test.get('flight') and kind = 'revenue') <= 2
  and (select count(*) from public.ledger_entries where idempotency_key = 'flight:' || test.get('flight') || ':pax') <= 1, 'revenue posted at most once');
select test.ok((select coalesce(sum(amount_cents), 0) from public.ledger_entries where ref_id = test.get('flight') and kind = 'revenue')
  = (select coalesce(sum(paid_cents), 0) from public.jobs where status = 'delivered' and id = any(test.get('load')::bigint[])),
  'revenue equals delivered job payouts');
select test.ok((select location_airport_id from public.aircraft where id = test.get('ac1')::uuid) = test.get('dest')::bigint, 'aircraft is at the destination');
select test.ok(not exists (select 1 from public.jobs where id = any(test.get('load')::bigint[]) and status not in ('delivered', 'held')), 'connecting jobs are held with their original destination');

-- 6. marketplace race ----------------------------------------------------------------
insert into public.market_listings (world_id, model_id, built_year, flight_hours, flight_cycles, condition_pct, price_cents, lease_monthly_cents, delivery_game_hours, expires_at)
values (test.get('world')::uuid, 'c208', 2015, 12000, 11000, 80, 30000000, 400000, 24, game.now() + interval '1 day')
returning test.set('listing', id::text);
set role authenticated;
select test.as_user('alice');
select test.ok((public.acquire_aircraft(test.get('a_air')::uuid, test.get('listing')::uuid, null, 'buy', test.get('gsp')::bigint, gen_random_uuid())->>'aircraft_id') is not null, 'Alice buys the listed Caravan');
select test.fails($$select public.acquire_aircraft(test.get('a_air')::uuid, null, 'a20n', 'buy', test.get('gsp')::bigint, gen_random_uuid())$$, 'level_too_low', 'jets are locked at company level 1');
select test.as_user('bob');
select test.fails($$select public.acquire_aircraft(test.get('b_air')::uuid, test.get('listing')::uuid, null, 'buy', test.get('avl')::bigint, gen_random_uuid())$$,
  'listing_unavailable', 'second buyer of the same used aircraft is rejected');
reset role;

-- 7. scheduled routes & offline limit -----------------------------------------------
update public.airlines set level = 3 where id = test.get('a_air')::uuid;   -- simulate progression
set role authenticated;
select test.as_user('alice');
select test.set('route', (public.create_route(test.get('a_air')::uuid, test.get('gsp')::bigint, test.get('dest')::bigint, test.get('ac2')::uuid,
  null, 0, true, null, true, gen_random_uuid())->>'route_id'));
select public.sync_world(test.get('world')::uuid);
reset role;
select test.advance(4 * 3600);   -- four real hours offline = 48 game hours at 12x
select game.cron_tick();
select test.set('sched', (select count(*)::text from public.flights where route_id = test.get('route')::uuid and status = 'completed'));
select test.ok(test.get('sched')::int >= 5, 'scheduled route kept flying offline: ' || test.get('sched') || ' completed flights');

set role authenticated;
select test.as_user('alice');
select public.sync_world(test.get('world')::uuid);   -- Alice checks in, then leaves for a long time
reset role;
update public.world_settings set offline_limit_hours = 2 where world_id = test.get('world')::uuid;
select test.set('seen', (select last_seen_at::text from public.airlines where id = test.get('a_air')::uuid));
select test.advance(10 * 3600);
select game.cron_tick();
select test.ok((select max(depart_at) from public.flights where route_id = test.get('route')::uuid) <= test.get('seen')::timestamptz + interval '2 hours',
  'no departures after the configured offline limit');
select test.ok((select max(occurred_at) from public.ledger_entries where airline_id = test.get('a_air')::uuid and category = 'administration')
  <= test.get('seen')::timestamptz + interval '2 hours', 'no overhead charged while dormant');
set role authenticated;
select test.as_user('alice');
select public.sync_world(test.get('world')::uuid);   -- Alice returns
reset role;
select test.set('before', (select count(*)::text from public.flights where route_id = test.get('route')::uuid));
select test.advance(3600);
select game.cron_tick();
select test.ok((select count(*) from public.flights where route_id = test.get('route')::uuid) > test.get('before')::int, 'operations resume after the player returns');

-- 7b. jobs only to unlocked airports; cabins, interiors, ACMI ---------------------------
select test.ok(not exists (select 1 from public.jobs j where j.world_id = test.get('world')::uuid and j.status = 'available'
   and not exists (select 1 from public.airport_access x where x.world_id = j.world_id and x.airport_id = j.dest_id)),
  'waiting jobs only go to airports someone has unlocked');
select test.ok((select job_slot_game_minutes from public.world_settings where world_id = test.get('world')::uuid) = 30, 'jobs refresh every 30 game minutes');
select test.set('rj', (game.add_aircraft(test.get('a_air')::uuid, 'e175', 'owned', 2020, 90, 1000, 800, test.get('gsp')::bigint,
  game.now() - interval '1 minute', 'idle', 0)).id::text);
select test.ok((select seats_y from public.aircraft where id = test.get('rj')::uuid) = 76, 'new aircraft start all-economy at reference seats');
set role authenticated;
select test.as_user('alice');
select test.fails($$select public.reconfigure_cabin(test.get('a_air')::uuid, test.get('ac1')::uuid, 6, 0, 2, 0, gen_random_uuid())$$,
  'class_not_available', 'commuter aircraft cannot get business class');
select test.fails($$select public.reconfigure_cabin(test.get('a_air')::uuid, test.get('rj')::uuid, 80, 0, 8, 0, gen_random_uuid())$$,
  'cabin_too_big', 'cabin cannot exceed the seat-unit limit');
select test.ok((public.reconfigure_cabin(test.get('a_air')::uuid, test.get('rj')::uuid, 60, 0, 8, 0, gen_random_uuid())->>'cost_cents')::bigint > 0,
  'E175 reconfigured to 8 business + 60 economy');
reset role;
select test.ok((select seats from public.aircraft where id = test.get('rj')::uuid) = 68
  and (select status from public.aircraft where id = test.get('rj')::uuid) = 'maintenance', 'reconfiguration changes seats and takes downtime');
set role authenticated;
select test.as_user('alice');
select test.fails($$select public.upgrade_interior(test.get('a_air')::uuid, test.get('rj')::uuid, 1, gen_random_uuid())$$, 'not_available', 'interior upgrade needs an idle aircraft');
select test.fails($$select public.acmi_lease(test.get('a_air')::uuid, 'a20n', 3, test.get('gsp')::bigint, gen_random_uuid())$$,
  'level_too_low', 'ACMI limited to one level above the airline');
select test.set('acmi', (public.acmi_lease(test.get('a_air')::uuid, 'at76', 3, test.get('gsp')::bigint, gen_random_uuid())->>'aircraft_id'));
select test.fails($$select public.reconfigure_cabin(test.get('a_air')::uuid, test.get('acmi')::uuid, 60, 0, 0, 0, gen_random_uuid())$$,
  'not_allowed_on_acmi', 'wet-leased aircraft cannot be reconfigured');
reset role;
select test.advance(90 * 60);   -- ACMI delivery (6 game hours) and the cabin work (~17 game hours) finish
select game.cron_tick();
set role authenticated;
select test.as_user('alice');
select test.ok((public.upgrade_interior(test.get('a_air')::uuid, test.get('rj')::uuid, 2, gen_random_uuid())->>'cost_cents')::bigint > 0, 'interior upgraded to Premium');
select test.set('acmi_flight', (public.dispatch_flight(test.get('a_air')::uuid, test.get('acmi')::uuid, test.get('dest')::bigint, '{}', gen_random_uuid())->>'flight_id'));
reset role;
select test.ok(not exists (select 1 from public.ledger_entries where ref_id = test.get('acmi_flight') and category in ('crew', 'maintenance_reserve')),
  'ACMI flights pay no crew or maintenance (included in the lease)');
select test.ok(exists (select 1 from public.ledger_entries where ref_id = test.get('acmi_flight') and category = 'fuel'), 'ACMI flights still pay fuel');
select test.advance(7 * 3600);   -- 3 game days = 6 real hours at 12x
select game.cron_tick();
select test.ok((select status from public.aircraft where id = test.get('acmi')::uuid) = 'returned', 'ACMI aircraft returned automatically at the end of the term');

-- 8. ledger reconciliation ----------------------------------------------------------
select test.ok(not exists (
  select 1 from public.airline_finances f
   where f.cash_cents <> (select coalesce(sum(amount_cents), 0) from public.ledger_entries l where l.airline_id = f.airline_id)),
  'cash balance equals the sum of the ledger for every airline');
select test.ok(not exists (
  select 1 from public.airline_finances f
   where f.cash_cents <> (select balance_after_cents from public.ledger_entries l where l.airline_id = f.airline_id order by id desc limit 1)),
  'last ledger balance equals cash');
select test.ok((select count(*) from public.flights where status = 'enroute' group by aircraft_id order by 1 desc limit 1) is distinct from 2,
  'no aircraft has two flights en route');

-- 8b. reports & rankings ----------------------------------------------------------
set role authenticated;
select test.as_user('alice');
select test.ok((public.finance_summary(test.get('a_air')::uuid, null)->>'revenue_cents')::bigint > 0, 'finance summary aggregates revenue');
select test.ok((select count(*) from public.route_performance(test.get('a_air')::uuid, null)) >= 1, 'route performance report');
select test.ok((select count(*) from public.world_rankings(test.get('world')::uuid)) = 2, 'rankings list both airlines');
select test.as_user('bob');
select test.fails($$select public.finance_summary(test.get('a_air')::uuid, null)$$, 'not_authorized', 'rival cannot read finance summary');
select test.ok((select count(*) from public.loan_offer(test.get('b_air')::uuid)) = 1, 'loan offer available');
select test.ok((public.take_loan(test.get('b_air')::uuid, 10000000, 12, gen_random_uuid())->>'loan_id') is not null, 'Bob takes a $100k loan');
select test.fails($$select public.take_loan(test.get('b_air')::uuid, 900000000000, 12, gen_random_uuid())$$, 'exceeds_borrowing_capacity', 'unlimited borrowing is prevented');
reset role;

-- 9. export / restore ---------------------------------------------------------------
set role authenticated;
select test.as_user('alice');
select test.set('backup', public.export_world(test.get('world')::uuid)::text);
reset role;
select test.set('ledger_n', (select count(*)::text from public.ledger_entries where world_id = test.get('world')::uuid));
select test.set('flights_n', (select count(*)::text from public.flights where world_id = test.get('world')::uuid));
select test.fails($$select game.restore_world(test.get('backup')::jsonb)$$, 'already exists', 'restore never overwrites an existing world');
delete from public.worlds where id = test.get('world')::uuid;
select test.ok((select count(*) from public.ledger_entries where world_id = test.get('world')::uuid) = 0, 'world deleted for restore test');
select game.restore_world(test.get('backup')::jsonb);
select test.ok((select count(*)::text from public.ledger_entries where world_id = test.get('world')::uuid) = test.get('ledger_n'), 'ledger restored');
select test.ok((select count(*)::text from public.flights where world_id = test.get('world')::uuid) = test.get('flights_n'), 'flights restored');
select test.ok(not exists (select 1 from public.airline_finances f
   where f.cash_cents <> (select coalesce(sum(amount_cents), 0) from public.ledger_entries l where l.airline_id = f.airline_id)),
  'restored world reconciles');
set role authenticated;
select test.as_user('alice');
select test.ok((public.sync_world(test.get('world')::uuid)->>'airline_id') = test.get('a_air'), 'restored world is playable');
reset role;

select 'ALL DATABASE TESTS PASSED' as result;
