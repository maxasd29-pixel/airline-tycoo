-- =============================================================================
-- Simulation engine primitives (pure functions). Mirrored in src/engine/*.ts;
-- tests/engine-parity.test.ts checks the two implementations agree.
-- =============================================================================

-- Tier-indexed constants (index 1..6). Gameplay values, not real-world data.
create or replace function game.tier_const(p_name text, p_tier int) returns bigint
language sql immutable as $$
  select (case p_name
    when 'landing_per_t_cents'   then array[200, 300, 450, 650, 850, 1000]
    when 'landing_min_cents'     then array[1000, 2500, 6000, 15000, 30000, 50000]
    when 'handling_pax_cents'    then array[300, 600, 900, 1300, 1700, 2000]
    when 'handling_t_cents'      then array[1500, 2000, 2500, 3000, 3500, 4000]
    when 'access_fee_cents'      then array[500000, 2500000, 10000000, 40000000, 120000000, 300000000]
    when 'access_level'          then array[1, 1, 2, 4, 6, 8]
    when 'access_reputation'     then array[0, 0, 20, 35, 50, 60]
    when 'job_groups_per_slot'   then array[1, 2, 3, 4, 6, 8]
    when 'job_cargo_per_slot'    then array[1, 1, 1, 2, 3, 4]
    when 'job_cap'               then array[6, 12, 18, 26, 36, 48]
    when 'job_max_group'         then array[3, 6, 10, 20, 40, 60]
    when 'demand_weight'         then array[1, 3, 8, 20, 45, 80]
    when 'dest_weight'           then array[1, 2, 4, 8, 16, 24]
  end)[greatest(1, least(6, p_tier))]::bigint;
$$;

create or replace function game.level_thresholds() returns bigint[]
language sql immutable as $$ select array[0, 300, 1500, 6000, 20000, 60000, 160000, 400000, 1000000, 2500000]::bigint[] $$;

create or replace function game.level_for_xp(p_xp bigint) returns int
language sql immutable as $$
  select coalesce(max(i), 1)::int from generate_subscripts(game.level_thresholds(), 1) i
   where (game.level_thresholds())[i] <= p_xp;
$$;

create or replace function game.distance_km(lat1 double precision, lon1 double precision, lat2 double precision, lon2 double precision)
returns double precision language sql immutable as $$
  select 2 * 6371.0088 * asin(least(1.0, sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lon2 - lon1) / 2), 2))));
$$;

create or replace function game.airport_distance(a bigint, b bigint) returns double precision
language sql stable as $$
  select game.distance_km(x.lat, x.lon, y.lat, y.lon) from public.airports x, public.airports y where x.id = a and y.id = b;
$$;

create or replace function game.settings(p_world uuid) returns public.world_settings
language sql stable as $$ select * from public.world_settings where world_id = p_world $$;

-- Game clock: all players share it. game_time = game_epoch + (real - real_epoch) * speed
create or replace function game.game_time(p_world uuid, p_real timestamptz) returns timestamptz
language sql stable as $$
  select w.game_epoch + (p_real - w.real_epoch) * s.sim_speed
    from public.worlds w join public.world_settings s on s.world_id = w.id where w.id = p_world;
$$;

-- Real duration for a span of game minutes
create or replace function game.real_interval(p_world uuid, p_game_minutes numeric) returns interval
language sql stable as $$
  select make_interval(secs => (p_game_minutes * 60 / s.sim_speed)::double precision)
    from public.world_settings s where s.world_id = p_world;
$$;

create or replace function game.slot_of(p_world uuid, p_real timestamptz) returns bigint
language sql stable as $$
  select floor(extract(epoch from (p_real - w.real_epoch)) * s.sim_speed / 60.0 / s.job_slot_game_minutes)::bigint
    from public.worlds w join public.world_settings s on s.world_id = w.id where w.id = p_world;
$$;

-- -------------------------------------------------------------------- pricing
create or replace function game.fare_cents(s public.world_settings, p_km numeric, p_class text default 'economy')
returns bigint language sql immutable as $$
  select round((s.fare_base_cents
           + s.fare_per_km_cents * least(p_km, 2000)
           + s.fare_per_km_long_cents * greatest(p_km - 2000, 0))
         * case p_class when 'premium_economy' then 1.6 when 'business' then 3.0 when 'first' then 5.0 else 1.0 end)::bigint;
$$;

create or replace function game.cargo_cents(s public.world_settings, p_km numeric, p_kg numeric, p_type text default 'standard')
returns bigint language sql immutable as $$
  select round((s.cargo_base_cents_per_kg + s.cargo_per_km_cents_per_kg * p_km) * p_kg
         * case p_type when 'express' then 1.6 when 'perishable' then 1.4 when 'high_value' then 2.2
                       when 'mail' then 1.2 when 'industrial' then 0.8 else 1.0 end)::bigint;
$$;

create or replace function game.climb_descent_min(p_category text) returns numeric
language sql immutable as $$
  select case p_category when 'ga' then 6 when 'commuter' then 10 when 'turboprop' then 14
    when 'regional_jet' then 18 when 'narrowbody' then 22 when 'freighter' then 24 else 28 end::numeric;
$$;

-- Cockpit pay scales with aircraft class (single-pilot commuter vs widebody captains). Simulated.
create or replace function game.crew_rate_mult(p_category text) returns numeric
language sql immutable as $$
  select case p_category when 'ga' then 0.35 when 'commuter' then 0.5 when 'turboprop' then 0.75
    when 'regional_jet' then 0.85 when 'narrowbody' then 1.0 when 'freighter' then 1.1 else 1.3 end::numeric;
$$;

create or replace function game.taxi_min(p_category text) returns numeric
language sql immutable as $$
  select case p_category when 'ga' then 6 when 'commuter' then 10 when 'widebody' then 20 else 15 end::numeric;
$$;

-- Maximum distance for a given load (practical range is at reference payload; lighter
-- loads gain up to +10 %). Applies the same rule as src/engine/flight.ts.
create or replace function game.max_range_km(m public.aircraft_models, p_load_frac numeric)
returns numeric language sql immutable as $$
  select m.range_km * (1 + 0.10 * (1 - least(1, greatest(0, p_load_frac))));
$$;

create or replace function game.load_fraction(m public.aircraft_models, p_seats int, p_cargo_cap int, p_pax int, p_cargo int)
returns numeric language sql immutable as $$
  select greatest(
    case when p_seats > 0 then p_pax::numeric / p_seats else 0 end,
    case when p_cargo_cap > 0 then p_cargo::numeric / p_cargo_cap else 0 end);
$$;

-- Full operating-cost quote for one flight. Returns jsonb with every component (cents).
create or replace function game.flight_quote(
  m public.aircraft_models, s public.world_settings, p_km numeric, p_pax int, p_cargo_kg int,
  p_seats int, p_cargo_cap int, p_origin_tier int, p_dest_tier int, p_condition numeric, p_kind text)
returns jsonb language plpgsql immutable as $$
declare
  v_air numeric; v_taxi numeric; v_block numeric; v_load numeric; v_fuel_kg numeric;
  v_fuel bigint; v_crew bigint; v_mx bigint; v_landing bigint; v_handling bigint; v_bh numeric;
  v_cockpit numeric;
begin
  v_air   := p_km / m.cruise_kmh * 60 + game.climb_descent_min(m.category);
  v_taxi  := game.taxi_min(m.category);
  v_block := v_air + v_taxi;
  v_bh    := v_block / 60;
  v_load  := game.load_fraction(m, p_seats, p_cargo_cap, p_pax, p_cargo_kg);
  v_fuel_kg := m.fuel_kg_h * (v_air / 60) * (0.9 + 0.1 * v_load) + m.fuel_kg_h * (v_taxi / 60) * 0.25;
  v_fuel  := round(v_fuel_kg * s.fuel_price_cents_per_kg);
  v_cockpit := m.crew_cockpit * case when v_bh > 8 then 1.5 else 1 end * game.crew_rate_mult(m.category);
  v_crew  := round(v_bh * (v_cockpit * s.crew_cockpit_cents_per_h + m.crew_cabin * s.crew_cabin_cents_per_h));
  v_mx    := round(v_bh * m.mx_cost_bh_usd * 100 * s.maintenance_multiplier * (1 + (100 - p_condition) / 200));
  v_landing := greatest(game.tier_const('landing_min_cents', p_dest_tier),
                        round(game.tier_const('landing_per_t_cents', p_dest_tier) * m.mtow_kg / 1000.0));
  v_handling := case when p_kind = 'reposition' then 0 else
                round(p_pax * game.tier_const('handling_pax_cents', p_dest_tier)
                      + p_cargo_kg / 1000.0 * game.tier_const('handling_t_cents', p_dest_tier)) end;
  return jsonb_build_object(
    'airborne_min', round(v_air, 2), 'block_min', round(v_block, 2), 'load_frac', round(v_load, 4),
    'fuel_kg', round(v_fuel_kg), 'fuel_cents', v_fuel, 'crew_cents', v_crew, 'maintenance_cents', v_mx,
    'landing_cents', v_landing, 'handling_cents', v_handling,
    'total_cents', v_fuel + v_crew + v_mx + v_landing + v_handling,
    'max_range_km', round(game.max_range_km(m, v_load), 1));
end $$;

-- Current market value of an aircraft (simulated). Used for purchases, sales, fleet value.
create or replace function game.aircraft_value_cents(m public.aircraft_models, s public.world_settings,
  p_built_year int, p_game_year int, p_condition numeric) returns bigint
language sql immutable as $$
  with p as (
    select (m.ref_value_musd * 100000000 * s.price_scale) as base,
           greatest(0, p_game_year - p_built_year) as age,
           case when m.production_status = 'in_production' then 0
                else least(25, greatest(5, (p_game_year - m.intro_year) / 2)) end as ref_age)
  select round(p.base * greatest(0.2, power(0.96, p.age)) / greatest(0.2, power(0.96, p.ref_age))
               * (0.7 + 0.3 * p_condition / 100))::bigint from p;
$$;

create or replace function game.world_year(p_world uuid) returns int
language sql stable as $$ select extract(year from game.game_time(p_world, game.now()) at time zone 'UTC')::int $$;

-- Daily origin-destination passenger demand (one direction), gravity model.
-- Simulated: no real traffic statistics are used.
create or replace function game.od_daily_demand(s public.world_settings, p_tier_o int, p_tier_d int, p_km numeric, p_game_ts timestamptz)
returns numeric language sql immutable as $$
  select 2.25 * s.demand_multiplier
       * game.tier_const('demand_weight', p_tier_o) * game.tier_const('demand_weight', p_tier_d)
       / (1 + power(p_km / 1500.0, 1.2))
       * case when p_km < 150 then 0.4 + p_km / 250.0 else 1 end
       * case extract(isodow from p_game_ts at time zone 'UTC') when 5 then 1.12 when 7 then 1.10 when 2 then 0.9 when 3 then 0.9 else 1 end
       * case when extract(month from p_game_ts at time zone 'UTC') in (6,7,8,12) then 1.1
              when extract(month from p_game_ts at time zone 'UTC') in (1,2) then 0.9 else 1 end;
$$;
