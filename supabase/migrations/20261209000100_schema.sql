-- =============================================================================
-- Global Airline Tycoon - core schema
-- Non-destructive: every statement is "create ... if not exists" or additive.
-- Money is stored as bigint cents. All timestamps are timestamptz (UTC).
-- Real (wall-clock) timestamps drive the simulation; "game time" is derived.
-- =============================================================================

create extension if not exists pg_trgm;
create extension if not exists pgcrypto;

create schema if not exists game;      -- internal functions (NOT exposed through the API)
revoke all on schema game from public;

-- -----------------------------------------------------------------------------
-- Server clock. game.now() is the ONLY time source used by game logic.
-- The offset exists solely so automated tests can fast-forward; it is stored in a
-- table that API users cannot read or write. Browser clocks are never consulted.
-- -----------------------------------------------------------------------------
create table if not exists game.clock (
  id boolean primary key default true check (id),
  offset_seconds bigint not null default 0
);
insert into game.clock (id, offset_seconds) values (true, 0) on conflict do nothing;

create or replace function game.now() returns timestamptz
language sql stable as $$
  select now() + make_interval(secs => coalesce((select offset_seconds from game.clock where id), 0));
$$;

-- -----------------------------------------------------------------------------
-- Static reference data (shared by every world)
-- -----------------------------------------------------------------------------
create table if not exists public.airports (
  id bigint primary key,
  ourairports_id bigint,
  ident text not null,
  icao text,
  iata text,
  gps_code text,
  local_code text,
  name text not null,
  municipality text,
  served_city text,
  iso_country text not null,
  iso_region text,
  region_name text,
  continent text,
  lat double precision not null check (lat between -90 and 90),
  lon double precision not null check (lon between -180 and 180),
  elevation_ft integer,
  elevation_m integer,
  facility_type text not null,
  scheduled_service boolean not null default false,
  b_size text,
  city_code text,
  wikidata text,
  wikipedia_link text,
  tier smallint not null check (tier between 1 and 6),
  tier_basis text,
  network boolean not null default false,
  max_runway_class smallint not null check (max_runway_class between 0 and 5),
  runway_basis text,
  longest_runway_ft integer,
  data_sources text not null,
  match_method text,
  match_flags text
);
create index if not exists airports_iata_idx on public.airports (iata) where iata is not null;
create index if not exists airports_icao_idx on public.airports (icao) where icao is not null;
create index if not exists airports_latlon_idx on public.airports (lat, lon);
create index if not exists airports_network_idx on public.airports (tier) where network;
create index if not exists airports_name_trgm on public.airports using gin (name gin_trgm_ops);
create index if not exists airports_city_trgm on public.airports using gin (served_city gin_trgm_ops);

create table if not exists public.aircraft_models (
  id text primary key,
  manufacturer text not null,
  family text not null,
  model text not null,
  category text not null,
  silhouette text not null,
  seats integer not null check (seats >= 0),
  seats_max integer not null,
  reference_config text not null,
  cargo_kg integer not null check (cargo_kg >= 0),
  range_km integer not null check (range_km > 0),
  cruise_kmh integer not null check (cruise_kmh > 0),
  fuel_kg_h integer not null,
  mtow_kg integer not null,
  runway_class smallint not null,
  crew_cockpit smallint not null,
  crew_cabin smallint not null,
  turnaround_min integer not null,
  intro_year integer not null,
  production_status text not null,
  availability text not null,
  ref_value_musd numeric(8,2) not null,
  unlock_level smallint not null,
  mx_interval_h integer not null,
  mx_downtime_h integer not null,
  mx_cost_bh_usd integer not null,
  reliability numeric(4,3) not null,
  spec_source text,
  simulated_fields text[]
);

-- -----------------------------------------------------------------------------
-- Players & worlds
-- -----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key,            -- = auth.users.id
  github_username text,
  display_name text not null default 'Pilot',
  avatar_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.worlds (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 60),
  owner_id uuid not null references public.profiles(id),
  invite_code text not null unique,
  mode text not null default 'competitive' check (mode in ('competitive', 'cooperative')),
  status text not null default 'active' check (status in ('active', 'paused', 'archived')),
  real_epoch timestamptz not null default now(),
  game_epoch timestamptz not null default '2026-01-01 06:00:00+00',
  seed bigint not null default (floor(random() * 2147483647))::bigint,
  schema_version integer not null default 1,
  created_at timestamptz not null default now()
);

-- Centralized, per-world balancing configuration. Defaults live here (one place).
create table if not exists public.world_settings (
  world_id uuid primary key references public.worlds(id) on delete cascade,
  sim_speed numeric(6,2) not null default 12 check (sim_speed between 1 and 120),
  offline_limit_hours integer not null default 48 check (offline_limit_hours between 1 and 720),
  starting_cash_cents bigint not null default 200000000,
  price_scale numeric(6,4) not null default 0.10,
  lease_rate_monthly numeric(6,4) not null default 0.012,
  fuel_price_cents_per_kg integer not null default 85,
  crew_cockpit_cents_per_h integer not null default 20000,
  crew_cabin_cents_per_h integer not null default 5500,
  fare_base_cents integer not null default 5000,
  fare_per_km_cents numeric(8,3) not null default 14,
  fare_per_km_long_cents numeric(8,3) not null default 9,
  cargo_base_cents_per_kg integer not null default 40,
  cargo_per_km_cents_per_kg numeric(8,4) not null default 0.06,
  consolidation_bonus numeric(5,3) not null default 0.25,
  demand_multiplier numeric(6,3) not null default 1,
  cargo_demand_multiplier numeric(6,3) not null default 1,
  maintenance_multiplier numeric(6,3) not null default 1,
  airport_access_multiplier numeric(6,3) not null default 1,
  job_slot_game_minutes integer not null default 60,
  route_unlock_level integer not null default 3,
  loan_base_rate numeric(6,4) not null default 0.06,
  xp_multiplier numeric(6,3) not null default 1,
  ai_level text not null default 'none' check (ai_level in ('none', 'light', 'moderate', 'heavy')),
  event_frequency numeric(6,3) not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.world_members (
  world_id uuid not null references public.worlds(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  role text not null default 'member' check (role in ('owner', 'member')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'removed')),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  primary key (world_id, user_id)
);
create index if not exists world_members_user_idx on public.world_members (user_id);

-- -----------------------------------------------------------------------------
-- Airlines
-- -----------------------------------------------------------------------------
create table if not exists public.airlines (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.worlds(id) on delete cascade,
  owner_id uuid not null references public.profiles(id),
  name text not null check (char_length(name) between 2 and 50),
  code text not null check (code ~ '^[A-Z0-9]{2,3}$'),
  color_primary text not null default '#38bdf8' check (color_primary ~ '^#[0-9a-fA-F]{6}$'),
  color_secondary text not null default '#0f172a' check (color_secondary ~ '^#[0-9a-fA-F]{6}$'),
  emblem jsonb not null default '{"shape":"circle","glyph":"wing"}',
  hq_airport_id bigint not null references public.airports(id),
  start_region text,
  business_model text not null default 'regional',
  reputation numeric(5,2) not null default 50 check (reputation between 0 and 100),
  level integer not null default 1,
  xp bigint not null default 0,
  last_seen_at timestamptz not null default now(),
  dormant_since timestamptz,
  created_at timestamptz not null default now(),
  unique (world_id, code),
  unique (world_id, name)
);
-- Competitive default: one airline per owner per world.
create unique index if not exists airlines_owner_world_uq on public.airlines (world_id, owner_id);

create table if not exists public.airline_members (
  airline_id uuid not null references public.airlines(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  permissions text[] not null default array['dispatch','fleet','routes','finance','admin'],
  added_at timestamptz not null default now(),
  primary key (airline_id, user_id)
);
create index if not exists airline_members_user_idx on public.airline_members (user_id);

create table if not exists public.airline_finances (
  airline_id uuid primary key references public.airlines(id) on delete cascade,
  world_id uuid not null references public.worlds(id) on delete cascade,
  cash_cents bigint not null default 0,
  debt_cents bigint not null default 0,
  lifetime_revenue_cents bigint not null default 0,
  lifetime_opex_cents bigint not null default 0,
  lifetime_capex_cents bigint not null default 0,
  passengers_carried bigint not null default 0,
  cargo_kg_carried bigint not null default 0,
  flights_completed bigint not null default 0,
  rpk bigint not null default 0,
  ask bigint not null default 0,
  next_overhead_at timestamptz,
  updated_at timestamptz not null default now()
);

-- Auditable ledger. Every cash movement is exactly one row; idempotency_key makes
-- double-posting impossible (e.g. "flight:<id>:revenue").
create table if not exists public.ledger_entries (
  id bigint generated by default as identity primary key,
  world_id uuid not null references public.worlds(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  occurred_at timestamptz not null,       -- real time of the economic event (may be in the past for catch-up)
  posted_at timestamptz not null default now(),
  category text not null,
  kind text not null check (kind in ('revenue', 'opex', 'capex', 'financing', 'asset_sale', 'equity')),
  amount_cents bigint not null,           -- signed: + money in, - money out
  balance_after_cents bigint not null,
  ref_type text,
  ref_id text,
  memo text,
  idempotency_key text not null unique
);
create index if not exists ledger_airline_time_idx on public.ledger_entries (airline_id, occurred_at desc);

-- -----------------------------------------------------------------------------
-- Airport access & facilities
-- -----------------------------------------------------------------------------
create table if not exists public.airport_access (
  world_id uuid not null references public.worlds(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  airport_id bigint not null references public.airports(id),
  kind text not null default 'station',
  fee_paid_cents bigint not null default 0,
  unlocked_at timestamptz not null default now(),
  primary key (airline_id, airport_id)
);
create index if not exists airport_access_world_idx on public.airport_access (world_id, airport_id);

create table if not exists public.airport_facilities (  -- Phase 3 (hubs/maintenance bases): table only
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.worlds(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  airport_id bigint not null references public.airports(id),
  facility_type text not null check (facility_type in ('focus_city','regional_hub','international_hub','maintenance_base','cargo_hub')),
  level smallint not null default 1,
  created_at timestamptz not null default now(),
  unique (airline_id, airport_id, facility_type)
);

-- -----------------------------------------------------------------------------
-- Fleet
-- -----------------------------------------------------------------------------
create table if not exists public.market_listings (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.worlds(id) on delete cascade,
  model_id text not null references public.aircraft_models(id),
  built_year integer not null,
  flight_hours integer not null,
  flight_cycles integer not null,
  condition_pct numeric(5,2) not null,
  price_cents bigint not null,
  lease_monthly_cents bigint not null,
  delivery_game_hours integer not null,
  listed_at timestamptz not null default now(),
  expires_at timestamptz not null,
  sold_to_airline_id uuid references public.airlines(id),
  sold_at timestamptz
);
create index if not exists market_open_idx on public.market_listings (world_id) where sold_to_airline_id is null;

create table if not exists public.aircraft (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.worlds(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  model_id text not null references public.aircraft_models(id),
  registration text not null,
  nickname text,
  ownership text not null check (ownership in ('owned', 'leased')),
  status text not null default 'idle' check (status in ('delivery', 'idle', 'flying', 'maintenance', 'sold', 'returned')),
  location_airport_id bigint references public.airports(id),
  current_flight_id uuid,
  available_at timestamptz not null default now(),
  seats integer not null,
  cargo_kg integer not null,
  built_year integer not null,
  condition_pct numeric(5,2) not null default 100,
  total_hours numeric(12,2) not null default 0,
  total_cycles integer not null default 0,
  hours_since_check numeric(10,2) not null default 0,
  livery jsonb not null default '{}',
  route_id uuid,
  acquired_at timestamptz not null default now(),
  disposed_at timestamptz,
  unique (world_id, registration)
);
create index if not exists aircraft_airline_idx on public.aircraft (airline_id) where status not in ('sold','returned');
create index if not exists aircraft_world_status_idx on public.aircraft (world_id, status);

-- Private economics of each aircraft (purchase price etc.)
create table if not exists public.aircraft_financials (
  aircraft_id uuid primary key references public.aircraft(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  acquisition_cents bigint not null default 0,
  lifetime_revenue_cents bigint not null default 0,
  lifetime_cost_cents bigint not null default 0,
  sale_proceeds_cents bigint
);

create table if not exists public.aircraft_history (     -- ownership & status history
  id bigint generated by default as identity primary key,
  world_id uuid not null references public.worlds(id) on delete cascade,
  aircraft_id uuid not null,
  airline_id uuid,
  event text not null,
  details jsonb not null default '{}',
  occurred_at timestamptz not null default now()
);

create table if not exists public.maintenance_records (
  id bigint generated by default as identity primary key,
  world_id uuid not null references public.worlds(id) on delete cascade,
  aircraft_id uuid not null references public.aircraft(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  check_type text not null,
  started_at timestamptz not null,
  completes_at timestamptz not null,
  cost_cents bigint not null,
  hours_at_check numeric(12,2) not null
);

create table if not exists public.leases (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.worlds(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  aircraft_id uuid not null references public.aircraft(id) on delete cascade,
  monthly_cents bigint not null,
  next_payment_at timestamptz not null,
  payments_made integer not null default 0,
  status text not null default 'active' check (status in ('active', 'returned')),
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

create table if not exists public.loans (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.worlds(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  principal_cents bigint not null check (principal_cents > 0),
  annual_rate numeric(6,4) not null,
  term_payments integer not null,
  payment_cents bigint not null,
  remaining_cents bigint not null,
  payments_made integer not null default 0,
  next_payment_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'repaid')),
  created_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Routes, flights, jobs
-- -----------------------------------------------------------------------------
create table if not exists public.routes (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.worlds(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  origin_id bigint not null references public.airports(id),
  dest_id bigint not null references public.airports(id),
  aircraft_id uuid references public.aircraft(id),
  fare_cents integer not null,
  cargo_enabled boolean not null default true,
  min_load_factor numeric(4,3) not null default 0.25,
  min_departure_interval_game_min integer,       -- optional frequency cap
  auto_maintenance boolean not null default true,
  status text not null default 'active' check (status in ('active', 'suspended', 'deleted')),
  suspended_reason text,
  consecutive_cancellations integer not null default 0,
  last_departure_at timestamptz,
  created_at timestamptz not null default now(),
  check (origin_id <> dest_id)
);
create index if not exists routes_world_od_idx on public.routes (world_id, origin_id, dest_id) where status = 'active';

create table if not exists public.flights (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.worlds(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  aircraft_id uuid not null references public.aircraft(id) on delete cascade,
  route_id uuid references public.routes(id),
  kind text not null check (kind in ('manual', 'scheduled', 'reposition')),
  origin_id bigint not null references public.airports(id),
  dest_id bigint not null references public.airports(id),
  distance_km numeric(9,2) not null,
  depart_at timestamptz not null,
  arrive_at timestamptz not null,
  block_game_minutes numeric(9,2) not null,
  pax integer not null default 0,
  cargo_kg integer not null default 0,
  status text not null default 'enroute' check (status in ('enroute', 'completed', 'cancelled')),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  check (arrive_at > depart_at)
);
create index if not exists flights_enroute_idx on public.flights (world_id, arrive_at) where status = 'enroute';
create index if not exists flights_airline_idx on public.flights (airline_id, depart_at desc);
create index if not exists flights_aircraft_idx on public.flights (aircraft_id, depart_at desc);
-- An aircraft can never have two flights en route at once (hard guarantee).
create unique index if not exists flights_one_enroute_per_aircraft on public.flights (aircraft_id) where status = 'enroute';

create or replace view public.active_flights with (security_invoker = true) as
  select * from public.flights where status = 'enroute';
create or replace view public.completed_flights with (security_invoker = true) as
  select * from public.flights where status = 'completed';

create table if not exists public.flight_financials (   -- private to the operating airline
  flight_id uuid primary key references public.flights(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  expected_revenue_cents bigint not null default 0,
  expected_cost_cents bigint not null default 0,
  cost_breakdown jsonb not null default '{}',
  consolidated boolean not null default false,
  actual_revenue_cents bigint,
  actual_cost_cents bigint
);

create table if not exists public.jobs (
  id bigint generated by default as identity primary key,
  world_id uuid not null references public.worlds(id) on delete cascade,
  kind text not null check (kind in ('pax', 'cargo')),
  pax_class text check (pax_class in ('economy', 'premium_economy', 'business', 'first')),
  cargo_type text check (cargo_type in ('standard', 'express', 'perishable', 'high_value', 'mail', 'industrial')),
  quantity integer not null default 0,           -- passengers in the group
  weight_kg integer not null default 0,
  origin_id bigint not null references public.airports(id),
  dest_id bigint not null references public.airports(id),      -- final destination (kept across connections)
  current_airport_id bigint references public.airports(id),
  distance_km numeric(9,2) not null,
  payout_cents bigint not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  status text not null default 'available' check (status in ('available', 'in_flight', 'held', 'delivered', 'expired')),
  holder_airline_id uuid references public.airlines(id) on delete set null,
  flight_id uuid references public.flights(id) on delete set null,
  legs integer not null default 0,
  delivered_at timestamptz,
  paid_cents bigint,
  check ((kind = 'pax' and quantity > 0) or (kind = 'cargo' and weight_kg > 0))
);
create index if not exists jobs_open_idx on public.jobs (world_id, current_airport_id, status) where status in ('available', 'held');
create index if not exists jobs_flight_idx on public.jobs (flight_id) where flight_id is not null;
create or replace view public.passenger_jobs with (security_invoker = true) as select * from public.jobs where kind = 'pax';
create or replace view public.cargo_jobs with (security_invoker = true) as select * from public.jobs where kind = 'cargo';

create table if not exists public.flight_manifest (
  flight_id uuid not null references public.flights(id) on delete cascade,
  job_id bigint not null references public.jobs(id) on delete cascade,
  world_id uuid not null references public.worlds(id) on delete cascade,
  kind text not null,
  quantity integer not null,
  weight_kg integer not null,
  final_dest_id bigint not null,
  primary key (flight_id, job_id)
);
create or replace view public.passenger_manifests with (security_invoker = true) as select * from public.flight_manifest where kind = 'pax';
create or replace view public.cargo_manifests with (security_invoker = true) as select * from public.flight_manifest where kind = 'cargo';

-- Per-airport job generation checkpoint (persisted => reloading cannot regenerate jobs)
create table if not exists public.market_demand (
  world_id uuid not null references public.worlds(id) on delete cascade,
  airport_id bigint not null references public.airports(id),
  last_slot bigint not null,
  updated_at timestamptz not null default now(),
  primary key (world_id, airport_id)
);

-- -----------------------------------------------------------------------------
-- Multiplayer, events, notifications, simulation bookkeeping
-- -----------------------------------------------------------------------------
create table if not exists public.airline_agreements (   -- Phase 4: table only
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.worlds(id) on delete cascade,
  kind text not null,
  proposer_airline_id uuid not null references public.airlines(id) on delete cascade,
  partner_airline_id uuid not null references public.airlines(id) on delete cascade,
  terms jsonb not null default '{}',
  status text not null default 'proposed',
  created_at timestamptz not null default now()
);

create table if not exists public.world_events (          -- Phase 5: table only
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null references public.worlds(id) on delete cascade,
  kind text not null,
  title text not null,
  airport_id bigint references public.airports(id),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  effect jsonb not null default '{}'
);

create table if not exists public.world_activity (
  id bigint generated by default as identity primary key,
  world_id uuid not null references public.worlds(id) on delete cascade,
  airline_id uuid references public.airlines(id) on delete cascade,
  kind text not null,
  message text not null,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists world_activity_idx on public.world_activity (world_id, created_at desc);

create table if not exists public.chat_messages (
  id bigint generated by default as identity primary key,
  world_id uuid not null references public.worlds(id) on delete cascade,
  user_id uuid not null references public.profiles(id),
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id bigint generated by default as identity primary key,
  world_id uuid not null references public.worlds(id) on delete cascade,
  airline_id uuid not null references public.airlines(id) on delete cascade,
  kind text not null,
  title text not null,
  body text,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists notifications_airline_idx on public.notifications (airline_id, created_at desc);

create table if not exists public.achievements (
  airline_id uuid not null references public.airlines(id) on delete cascade,
  world_id uuid not null references public.worlds(id) on delete cascade,
  code text not null,
  achieved_at timestamptz not null default now(),
  primary key (airline_id, code)
);

create table if not exists public.daily_stats (           -- per airline per game day, for analytics
  airline_id uuid not null references public.airlines(id) on delete cascade,
  world_id uuid not null references public.worlds(id) on delete cascade,
  game_day date not null,
  revenue_cents bigint not null default 0,
  opex_cents bigint not null default 0,
  flights integer not null default 0,
  passengers integer not null default 0,
  cargo_kg bigint not null default 0,
  rpk bigint not null default 0,
  ask bigint not null default 0,
  cash_end_cents bigint,
  primary key (airline_id, game_day)
);

create table if not exists public.simulation_events (     -- processing log (auditing / debugging)
  id bigint generated by default as identity primary key,
  world_id uuid not null references public.worlds(id) on delete cascade,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  trigger text not null,
  flights_completed integer not null default 0,
  scheduled_departures integer not null default 0,
  periodic_charges integer not null default 0,
  more_pending boolean not null default false
);
create index if not exists simulation_events_world_idx on public.simulation_events (world_id, started_at desc);

create table if not exists public.simulation_checkpoints (
  world_id uuid primary key references public.worlds(id) on delete cascade,
  last_processed_at timestamptz not null default now(),
  last_trigger text
);

-- Idempotent client requests (double-clicks, retries after network failures)
create table if not exists public.action_log (
  airline_id uuid not null references public.airlines(id) on delete cascade,
  request_id uuid not null,
  action text not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (airline_id, request_id)
);

create table if not exists public.schema_migrations_app (
  version text primary key,
  applied_at timestamptz not null default now(),
  note text
);
insert into public.schema_migrations_app (version, note) values ('20261209000100', 'core schema') on conflict do nothing;
