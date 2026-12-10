-- =============================================================================
-- 2026-12-10  Jobs to unlocked airports only + faster job refresh, and Phase 3:
-- cabin reconfiguration, interior upgrades, short-term ACMI (wet) leases.
-- Additive and re-runnable: safe on a world that is already being played.
-- =============================================================================

-- ---------------------------------------------------------------- columns
alter table public.aircraft add column if not exists seats_y integer;
alter table public.aircraft add column if not exists seats_pe integer not null default 0;
alter table public.aircraft add column if not exists seats_j integer not null default 0;
alter table public.aircraft add column if not exists seats_f integer not null default 0;
alter table public.aircraft add column if not exists interior_level smallint not null default 0;
alter table public.aircraft add column if not exists acmi_end_at timestamptz;
alter table public.aircraft add column if not exists acmi_daily_cents bigint;
alter table public.flight_manifest add column if not exists fare_factor numeric(6,4) not null default 1;
update public.aircraft set seats_y = seats where seats_y is null;
alter table public.aircraft alter column seats_y set default 0;

alter table public.aircraft drop constraint if exists aircraft_ownership_check;
alter table public.aircraft add constraint aircraft_ownership_check check (ownership in ('owned', 'leased', 'acmi'));

-- new aircraft start in an all-economy cabin at the reference seat count
create or replace function game.default_cabin() returns trigger
language plpgsql as $$
begin
  if new.seats_y is null or (new.seats_y = 0 and new.seats_pe = 0 and new.seats_j = 0 and new.seats_f = 0 and new.seats > 0) then
    new.seats_y := new.seats;
  end if;
  return new;
end $$;
drop trigger if exists aircraft_default_cabin on public.aircraft;
create trigger aircraft_default_cabin before insert on public.aircraft for each row execute function game.default_cabin();

-- ---------------------------------------------------------------- faster jobs
alter table public.world_settings alter column job_slot_game_minutes set default 30;
update public.world_settings set job_slot_game_minutes = 30 where job_slot_game_minutes = 60;
-- retire waiting jobs to airports nobody has unlocked, and let every airport generate a fresh batch
update public.jobs j set status = 'expired'
 where j.status = 'available'
   and not exists (select 1 from public.airport_access x where x.world_id = j.world_id and x.airport_id = j.dest_id);
delete from public.market_demand;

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
    when 'job_cap'               then array[8, 16, 24, 32, 42, 56]
    when 'job_max_group'         then array[3, 6, 10, 20, 40, 60]
    when 'demand_weight'         then array[1, 3, 8, 20, 45, 80]
    when 'dest_weight'           then array[1, 2, 4, 8, 16, 24]
  end)[greatest(1, least(6, p_tier))]::bigint;
$$;

create or replace function game.generate_jobs(p_world uuid, p_airport bigint) returns integer
language plpgsql as $$
-- Jobs only travel to airports that at least one airline in this world has unlocked,
-- so every job a player sees can actually be flown (directly or via their network).
declare
  s public.world_settings; o public.airports; v_state public.market_demand; v_cur bigint;
  v_slots int; v_open int; v_cap int; v_made int := 0; i int; k int; v_n numeric; v_count int;
  v_dest bigint; v_dist numeric; v_r numeric; x int;
  v_class text; v_group int; v_type text; v_kg int; v_hours numeric; v_pay bigint; v_kind text;
begin
  select * into o from public.airports where id = p_airport;
  if not found or o.max_runway_class = 0 then return 0; end if;
  if not o.network and not exists (select 1 from public.airport_access where world_id = p_world and airport_id = p_airport) then
    return 0;
  end if;
  select * into s from public.world_settings where world_id = p_world;
  v_cur := game.slot_of(p_world, game.now());

  insert into public.market_demand (world_id, airport_id, last_slot) values (p_world, p_airport, v_cur - 3)
  on conflict do nothing;
  select * into v_state from public.market_demand where world_id = p_world and airport_id = p_airport for update;
  if v_state.last_slot >= v_cur then return 0; end if;

  update public.jobs set status = 'expired'
   where world_id = p_world and current_airport_id = p_airport and status = 'available' and expires_at < game.now();

  select count(*) into v_open from public.jobs
   where world_id = p_world and current_airport_id = p_airport and status = 'available';
  v_cap := game.tier_const('job_cap', o.tier);
  v_slots := least(v_cur - v_state.last_slot, 6);

  for i in 1..v_slots loop
    for k in 1..2 loop   -- k=1 passengers, k=2 cargo
      v_kind := case when k = 1 then 'pax' else 'cargo' end;
      v_n := game.tier_const(case when k = 1 then 'job_groups_per_slot' else 'job_cargo_per_slot' end, o.tier)
             * case when k = 1 then s.demand_multiplier else s.cargo_demand_multiplier * 0.6 end;
      v_count := floor(v_n)::int + case when random() < v_n - floor(v_n) then 1 else 0 end;
      for x in 1..v_count loop
        exit when v_open >= v_cap;
        v_dest := null;
        -- weighted pick among unlocked airports: bigger airports and nearer airports are more likely
        select c.id, c.d into v_dest, v_dist from (
          select a.id, a.tier, game.distance_km(o.lat, o.lon, a.lat, a.lon) as d
            from public.airports a
           where a.id <> o.id and a.max_runway_class > 0
             and a.id in (select airport_id from public.airport_access where world_id = p_world)
        ) c
        where c.d between 25 and 15000
        order by ln(greatest(random(), 1e-12)) / (game.tier_const('dest_weight', c.tier) / (1 + power(c.d / 700.0, 1.5))) desc
        limit 1;
        exit when v_dest is null;   -- nobody has unlocked another airport yet

        if v_kind = 'pax' then
          v_r := random();
          v_class := case when o.tier <= 3 then case when v_r < 0.9 then 'economy' else 'premium_economy' end
                          else case when v_r < 0.75 then 'economy' when v_r < 0.87 then 'premium_economy'
                                    when v_r < 0.97 then 'business' else 'first' end end;
          v_group := 1 + floor(power(random(), 2) * game.tier_const('job_max_group', o.tier))::int;
          if v_class in ('business', 'first') then v_group := greatest(1, v_group / 4); end if;
          v_hours := case when v_class = 'economy' then 12 + random() * 24 else 8 + random() * 12 end;
          v_pay := round(game.fare_cents(s, v_dist::numeric, v_class) * v_group * (0.9 + random() * 0.2));
          insert into public.jobs (world_id, kind, pax_class, quantity, origin_id, dest_id, current_airport_id,
            distance_km, payout_cents, expires_at)
          values (p_world, 'pax', v_class, v_group, o.id, v_dest, o.id, round(v_dist::numeric, 2), v_pay,
            game.now() + game.real_interval(p_world, (v_hours * 60)::numeric));
        else
          v_r := random();
          v_type := case when v_r < 0.35 then 'standard' when v_r < 0.55 then 'express' when v_r < 0.67 then 'perishable'
                         when v_r < 0.75 then 'high_value' when v_r < 0.88 then 'mail'
                         else case when o.tier >= 3 then 'industrial' else 'standard' end end;
          v_kg := round(case v_type when 'express' then 20 + random() * 480 when 'high_value' then 10 + random() * 290
                         when 'mail' then 50 + random() * 750 when 'perishable' then 100 + random() * 1900
                         when 'industrial' then 1000 + random() * 7000 else 200 + random() * 2800 end
                    * case o.tier when 1 then 0.3 when 2 then 0.5 when 3 then 1 when 4 then 2 when 5 then 4 else 6 end)::int;
          v_kg := greatest(10, v_kg);
          v_hours := case v_type when 'express' then 6 + random() * 6 when 'perishable' then 8 + random() * 8
                       when 'high_value' then 12 + random() * 24 when 'mail' then 12 + random() * 24 else 24 + random() * 36 end;
          v_pay := round(game.cargo_cents(s, v_dist::numeric, v_kg, v_type) * (0.9 + random() * 0.2));
          insert into public.jobs (world_id, kind, cargo_type, weight_kg, origin_id, dest_id, current_airport_id,
            distance_km, payout_cents, expires_at)
          values (p_world, 'cargo', v_type, v_kg, o.id, v_dest, o.id, round(v_dist::numeric, 2), v_pay,
            game.now() + game.real_interval(p_world, (v_hours * 60)::numeric));
        end if;
        v_open := v_open + 1; v_made := v_made + 1;
      end loop;
    end loop;
  end loop;

  update public.market_demand set last_slot = v_cur, updated_at = now() where world_id = p_world and airport_id = p_airport;
  return v_made;
end $$;

create or replace function game.complete_flight(p_flight uuid) returns boolean
language plpgsql as $$
declare
  f public.flights; ac public.aircraft; m public.aircraft_models; ff public.flight_financials;
  s public.world_settings; v_bonus numeric; j record;
  v_pax_rev bigint := 0; v_cargo_rev bigint := 0; v_pay bigint; v_late boolean;
  v_bh numeric; v_o public.airports; v_d public.airports; v_fin public.airline_finances; v_cost bigint;
begin
  update public.flights set status = 'completed', completed_at = game.now()
   where id = p_flight and status = 'enroute' and arrive_at <= game.now()
   returning * into f;
  if not found then return false; end if;

  select * into ac from public.aircraft where id = f.aircraft_id for update;
  select * into m from public.aircraft_models where id = ac.model_id;
  select * into s from public.world_settings where world_id = f.world_id;
  select * into ff from public.flight_financials where flight_id = f.id;
  select * into v_o from public.airports where id = f.origin_id;
  select * into v_d from public.airports where id = f.dest_id;
  v_bh := f.block_game_minutes / 60.0;

  update public.aircraft set
    status = case when status = 'flying' then 'idle' else status end,
    location_airport_id = f.dest_id,
    current_flight_id = null,
    available_at = f.arrive_at + game.real_interval(f.world_id, m.turnaround_min),
    total_hours = total_hours + v_bh,
    total_cycles = total_cycles + 1,
    hours_since_check = hours_since_check + v_bh,
    condition_pct = greatest(20, condition_pct - (0.15 + 0.05 * v_bh))
  where id = ac.id;

  if f.kind = 'scheduled' then
    v_pax_rev := coalesce((ff.cost_breakdown->>'pax_revenue_cents')::bigint, 0);
    v_cargo_rev := coalesce((ff.cost_breakdown->>'cargo_revenue_cents')::bigint, 0);
  elsif f.kind = 'manual' then
    v_bonus := case when ff.consolidated then 1 + s.consolidation_bonus else 1 end;
    for j in select * from public.jobs where flight_id = f.id for update loop
      if j.dest_id = f.dest_id then
        v_late := f.arrive_at > j.expires_at;
        v_pay := round(j.payout_cents * v_bonus * case when v_late then 0.7 else 1 end
                 * coalesce((select fare_factor from public.flight_manifest where flight_id = f.id and job_id = j.id), 1));
        update public.jobs set status = 'delivered', delivered_at = f.arrive_at, current_airport_id = f.dest_id,
               paid_cents = v_pay, legs = legs + 1 where id = j.id;
        if j.kind = 'pax' then
          v_pay := round(v_pay * (1 + 0.04 * coalesce(ac.interior_level, 0)));
          update public.jobs set paid_cents = v_pay where id = j.id;
          v_pax_rev := v_pax_rev + v_pay;
        else v_cargo_rev := v_cargo_rev + v_pay; end if;
        perform game.adjust_reputation(f.airline_id, case when v_late then -0.05 else 0.01 end);
      else
        -- connecting: job stays with this airline at the connecting airport, final destination unchanged
        update public.jobs set status = 'held', current_airport_id = f.dest_id, flight_id = null, legs = legs + 1
         where id = j.id;
      end if;
    end loop;
  end if;

  perform game.post_ledger(f.airline_id, v_pax_rev, 'passenger_revenue', 'revenue', 'flight:' || f.id || ':pax',
    'flight', f.id::text, null, f.arrive_at);
  perform game.post_ledger(f.airline_id, v_cargo_rev, 'cargo_revenue', 'revenue', 'flight:' || f.id || ':cargo',
    'flight', f.id::text, null, f.arrive_at);

  v_cost := coalesce(ff.expected_cost_cents, 0);
  update public.flight_financials set actual_revenue_cents = v_pax_rev + v_cargo_rev, actual_cost_cents = v_cost
   where flight_id = f.id;
  update public.aircraft_financials set
    lifetime_revenue_cents = lifetime_revenue_cents + v_pax_rev + v_cargo_rev,
    lifetime_cost_cents = lifetime_cost_cents + v_cost
   where aircraft_id = ac.id;
  update public.airline_finances set
    passengers_carried = passengers_carried + f.pax,
    cargo_kg_carried = cargo_kg_carried + f.cargo_kg,
    flights_completed = flights_completed + 1,
    rpk = rpk + round(f.pax * f.distance_km),
    ask = ask + round(ac.seats * f.distance_km)
   where airline_id = f.airline_id
   returning * into v_fin;
  insert into public.daily_stats (airline_id, world_id, game_day, flights, passengers, cargo_kg, rpk, ask)
  values (f.airline_id, f.world_id, (game.game_time(f.world_id, f.arrive_at) at time zone 'UTC')::date,
          1, f.pax, f.cargo_kg, round(f.pax * f.distance_km), round(ac.seats * f.distance_km))
  on conflict (airline_id, game_day) do update set
    flights = daily_stats.flights + 1, passengers = daily_stats.passengers + excluded.passengers,
    cargo_kg = daily_stats.cargo_kg + excluded.cargo_kg, rpk = daily_stats.rpk + excluded.rpk, ask = daily_stats.ask + excluded.ask;

  perform game.add_xp(f.airline_id, 10 + f.pax + f.cargo_kg / 200);
  if coalesce(ac.interior_level, 0) > 0 and f.kind <> 'reposition' then
    perform game.adjust_reputation(f.airline_id, 0.005 * ac.interior_level);
  end if;

  -- achievements (milestones that depend on flights)
  if v_pax_rev + v_cargo_rev > v_cost and f.kind <> 'reposition' then
    perform game.award(f.airline_id, 'first_profitable_flight', 'First profitable flight');
  end if;
  if v_fin.passengers_carried >= 100 then perform game.award(f.airline_id, 'first_100_passengers', 'First 100 passengers'); end if;
  if v_o.iso_country <> v_d.iso_country and f.kind <> 'reposition' then
    perform game.award(f.airline_id, 'first_international_flight', 'First international flight');
  end if;
  if (v_o.continent = 'NA' and v_d.continent = 'EU') or (v_o.continent = 'EU' and v_d.continent = 'NA') then
    perform game.award(f.airline_id, 'first_transatlantic', 'First transatlantic flight');
  end if;
  if v_fin.lifetime_revenue_cents - v_fin.lifetime_opex_cents >= 100000000 then
    perform game.award(f.airline_id, 'first_million_profit', 'First $1M cumulative operating profit');
  end if;
  return true;
end $$;

create or replace function game.route_sales(p_route uuid, p_from bigint, p_to bigint, p_dep timestamptz)
returns jsonb language plpgsql as $$
-- Shared market: every active route on the same airport pair (either direction, any
-- airline) splits one finite daily demand. Premium cabins capture premium demand.
declare
  r public.routes; s public.world_settings; ao public.airports; ad public.airports; v_km numeric;
  v_D numeric; v_ref bigint; v_att_mine numeric := 0; v_att_all numeric := 0; v_deps_mine numeric := 1;
  c record; v_pf numeric; v_rep numeric; v_att numeric; v_deps numeric; v_share numeric;
  v_cargo int; v_cap int; v_noise numeric; v_fare bigint; ac public.aircraft; v_mine numeric;
  v_pf_c int := 0; v_pj int := 0; v_ppe int := 0; v_py int := 0; v_minT int; v_rev numeric; v_int numeric;
begin
  select * into r from public.routes where id = p_route;
  select * into s from public.world_settings where world_id = r.world_id;
  select * into ao from public.airports where id = p_from;
  select * into ad from public.airports where id = p_to;
  select * into ac from public.aircraft where id = r.aircraft_id;
  v_km := game.distance_km(ao.lat, ao.lon, ad.lat, ad.lon);
  v_D := game.od_daily_demand(s, ao.tier, ad.tier, v_km, game.game_time(r.world_id, p_dep));
  v_ref := game.fare_cents(s, v_km, 'economy');

  for c in
    select ro.id, ro.fare_cents, x.seats, x.cargo_kg, x.interior_level, m.cruise_kmh, m.category, m.turnaround_min,
           a.reputation, ro.min_departure_interval_game_min
      from public.routes ro
      join public.aircraft x on x.id = ro.aircraft_id
      join public.aircraft_models m on m.id = x.model_id
      join public.airlines a on a.id = ro.airline_id
     where ro.world_id = r.world_id and ro.status = 'active'
       and ((ro.origin_id = r.origin_id and ro.dest_id = r.dest_id) or (ro.origin_id = r.dest_id and ro.dest_id = r.origin_id))
  loop
    v_pf := least(1.6, greatest(0.15, power(v_ref::numeric / greatest(c.fare_cents, 1), 1.3)));
    v_rep := 0.7 + 0.6 * c.reputation / 100;
    v_deps := 1440.0 / (2 * (v_km / c.cruise_kmh * 60 + game.climb_descent_min(c.category) + game.taxi_min(c.category) + c.turnaround_min));
    if c.min_departure_interval_game_min is not null then
      v_deps := least(v_deps, 1440.0 / greatest(c.min_departure_interval_game_min, 30));
    end if;
    v_att := greatest(c.seats, c.cargo_kg / 100) * v_deps * v_pf * v_rep * (1 + 0.08 * coalesce(c.interior_level, 0));
    v_att_all := v_att_all + v_att;
    if c.id = r.id then v_att_mine := v_att; v_deps_mine := greatest(v_deps, 0.1); end if;
  end loop;

  v_cap := ac.cargo_kg;
  v_share := case when v_att_all > 0 then v_att_mine / v_att_all else 1 end;
  v_pf := least(1.6, greatest(0.15, power(v_ref::numeric / greatest(r.fare_cents, 1), 1.3)));
  select 0.7 + 0.6 * reputation / 100 into v_rep from public.airlines where id = r.airline_id;
  v_noise := 0.85 + random() * 0.3;
  v_mine := v_D * v_share * v_pf * v_rep / v_deps_mine * v_noise;   -- passengers wanting this departure
  v_minT := least(ao.tier, ad.tier);
  -- premium share of the market (simulated): more premium travel between big airports
  v_pf_c := least(coalesce(ac.seats_f, 0), floor(v_mine * case when v_minT >= 5 then 0.02 else 0 end))::int;
  v_pj  := least(coalesce(ac.seats_j, 0), floor(v_mine * (0.04 + case when v_minT >= 4 then 0.04 else 0 end)))::int;
  v_ppe := least(coalesce(ac.seats_pe, 0), floor(v_mine * 0.08))::int;
  v_py  := least(coalesce(ac.seats_y, ac.seats), greatest(0, floor(v_mine) - v_pf_c - v_pj - v_ppe))::int;
  v_cargo := case when r.cargo_enabled then
               least(v_cap, floor(v_D * 20 * s.cargo_demand_multiplier * v_share / v_deps_mine * (0.85 + random() * 0.3)))::int
             else 0 end;
  if ac.seats = 0 then
    v_cargo := least(v_cap, floor(v_D * 120 * s.cargo_demand_multiplier * v_share / v_deps_mine * (0.85 + random() * 0.3)))::int;
  end if;
  v_fare := r.fare_cents;
  v_int := 1 + 0.04 * coalesce(ac.interior_level, 0);
  v_rev := v_fare * (v_py + 1.6 * v_ppe + 3.0 * v_pj + 5.0 * v_pf_c) * v_int;
  return jsonb_build_object('pax', v_py + v_ppe + v_pj + v_pf_c, 'cargo_kg', greatest(v_cargo, 0),
    'pax_by_class', jsonb_build_object('economy', v_py, 'premium_economy', v_ppe, 'business', v_pj, 'first', v_pf_c),
    'pax_revenue_cents', round(v_rev)::bigint,
    'cargo_revenue_cents', game.cargo_cents(s, v_km, greatest(v_cargo, 0), 'standard'),
    'daily_demand', round(v_D, 1), 'share', round(v_share, 3), 'distance_km', round(v_km, 1));
end $$;

create or replace function game.create_flight(
  p_aircraft uuid, p_dest bigint, p_kind text, p_route uuid, p_depart timestamptz,
  p_pax int, p_cargo int, p_expected_revenue bigint, p_revenue_breakdown jsonb, p_consolidated boolean,
  p_allow_negative boolean)
returns public.flights language plpgsql as $$
declare
  ac public.aircraft; m public.aircraft_models; s public.world_settings; o public.airports; d public.airports;
  q jsonb; v_km numeric; f public.flights; v_ok boolean;
begin
  select * into ac from public.aircraft where id = p_aircraft for update;
  select * into m from public.aircraft_models where id = ac.model_id;
  select * into s from public.world_settings where world_id = ac.world_id;
  select * into o from public.airports where id = ac.location_airport_id;
  select * into d from public.airports where id = p_dest;
  v_km := game.distance_km(o.lat, o.lon, d.lat, d.lon);
  q := game.flight_quote(m, s, v_km, p_pax, p_cargo, ac.seats, ac.cargo_kg, o.tier, d.tier, ac.condition_pct, p_kind);
  if ac.ownership = 'acmi' then
    -- wet lease: crew and maintenance are included in the daily ACMI rate
    q := q || jsonb_build_object('crew_cents', 0, 'maintenance_cents', 0,
            'total_cents', (q->>'total_cents')::bigint - (q->>'crew_cents')::bigint - (q->>'maintenance_cents')::bigint);
  end if;
  if v_km > (q->>'max_range_km')::numeric then
    raise exception 'out_of_range: % km exceeds % km for this load', round(v_km), q->>'max_range_km' using errcode = 'P0001';
  end if;

  insert into public.flights (world_id, airline_id, aircraft_id, route_id, kind, origin_id, dest_id, distance_km,
    depart_at, arrive_at, block_game_minutes, pax, cargo_kg)
  values (ac.world_id, ac.airline_id, ac.id, p_route, p_kind, o.id, d.id, round(v_km, 2), p_depart,
    p_depart + game.real_interval(ac.world_id, (q->>'block_min')::numeric), (q->>'block_min')::numeric, p_pax, p_cargo)
  returning * into f;

  -- operating costs are paid at departure (fuel uplift, crew, fees)
  v_ok := game.post_ledger(ac.airline_id, -(q->>'fuel_cents')::bigint, 'fuel', 'opex', 'flight:' || f.id || ':fuel', 'flight', f.id::text, null, p_depart, p_allow_negative);
  v_ok := game.post_ledger(ac.airline_id, -(q->>'crew_cents')::bigint, 'crew', 'opex', 'flight:' || f.id || ':crew', 'flight', f.id::text, null, p_depart, true);
  v_ok := game.post_ledger(ac.airline_id, -(q->>'maintenance_cents')::bigint, 'maintenance_reserve', 'opex', 'flight:' || f.id || ':mx', 'flight', f.id::text, null, p_depart, true);
  v_ok := game.post_ledger(ac.airline_id, -(q->>'landing_cents')::bigint, 'landing_fees', 'opex', 'flight:' || f.id || ':landing', 'flight', f.id::text, null, p_depart, true);
  v_ok := game.post_ledger(ac.airline_id, -(q->>'handling_cents')::bigint, 'ground_handling', 'opex', 'flight:' || f.id || ':handling', 'flight', f.id::text, null, p_depart, true);

  insert into public.flight_financials (flight_id, airline_id, expected_revenue_cents, expected_cost_cents, cost_breakdown, consolidated)
  values (f.id, ac.airline_id, p_expected_revenue, (q->>'total_cents')::bigint, q || coalesce(p_revenue_breakdown, '{}'), p_consolidated);

  update public.aircraft set status = 'flying', current_flight_id = f.id where id = ac.id;
  return f;
end $$;

create or replace function game.process_routes(p_world uuid, p_budget int) returns int
language plpgsql as $$
declare
  r public.routes; ac public.aircraft; m public.aircraft_models; v_h timestamptz; v_t timestamptz;
  v_to bigint; v_kind text; v_sales jsonb; v_lf numeric; q jsonb; v_cash bigint; v_n int := 0; v_iter int;
  s public.world_settings; o public.airports; d public.airports; f public.flights;
begin
  select * into s from public.world_settings where world_id = p_world;
  for r in select * from public.routes where world_id = p_world and status = 'active' and aircraft_id is not null order by created_at loop
    v_h := game.airline_horizon(r.airline_id);
    v_iter := 0;
    loop
      v_iter := v_iter + 1;
      exit when v_iter > 60 or v_n >= p_budget;
      select * into ac from public.aircraft where id = r.aircraft_id for update;
      exit when not found or ac.status in ('sold', 'returned');
      if ac.status = 'flying' then
        exit when not game.complete_flight(ac.current_flight_id);
        continue;
      end if;
      if ac.status in ('maintenance', 'delivery') then
        exit when ac.available_at > game.now();
        update public.aircraft set status = 'idle' where id = ac.id;
        continue;
      end if;
      select * into m from public.aircraft_models where id = ac.model_id;
      v_t := greatest(ac.available_at, r.created_at);   -- never backdate before the route existed
      if r.min_departure_interval_game_min is not null and r.last_departure_at is not null then
        v_t := greatest(v_t, r.last_departure_at + game.real_interval(p_world, r.min_departure_interval_game_min));
      end if;
      exit when v_t > v_h;
      exit when ac.ownership = 'acmi' and v_t >= ac.acmi_end_at;

      if ac.ownership <> 'acmi' and ac.hours_since_check >= m.mx_interval_h then
        if r.auto_maintenance then
          perform game.begin_maintenance(ac.id, v_t, true);
          perform game.notify(r.airline_id, 'maintenance', ac.registration || ' entered scheduled maintenance');
          continue;
        elsif ac.hours_since_check >= m.mx_interval_h * 1.2 then
          update public.routes set status = 'suspended', suspended_reason = 'Aircraft grounded: maintenance overdue' where id = r.id;
          perform game.notify(r.airline_id, 'route', 'Route suspended', ac.registration || ' is grounded until maintenance is done.');
          exit;
        end if;
      end if;

      if ac.location_airport_id = r.origin_id then v_to := r.dest_id; v_kind := 'scheduled';
      elsif ac.location_airport_id = r.dest_id then v_to := r.origin_id; v_kind := 'scheduled';
      else v_to := r.origin_id; v_kind := 'reposition'; end if;

      if v_kind = 'scheduled' then
        v_sales := game.route_sales(r.id, ac.location_airport_id, v_to, v_t);
        v_lf := case when ac.seats > 0 then (v_sales->>'pax')::numeric / ac.seats
                     else (v_sales->>'cargo_kg')::numeric / greatest(ac.cargo_kg, 1) end;
        if v_lf < r.min_load_factor then
          update public.routes set consecutive_cancellations = consecutive_cancellations + 1 where id = r.id
            returning * into r;
          update public.aircraft set available_at = v_t + game.real_interval(p_world, 120) where id = ac.id;
          perform game.adjust_reputation(r.airline_id, -0.1);
          if r.consecutive_cancellations >= 6 then
            update public.routes set status = 'suspended', suspended_reason = 'Load factor below minimum on 6 consecutive departures' where id = r.id;
            perform game.notify(r.airline_id, 'route', 'Route suspended (low demand)',
              'Lower the fare, change aircraft or the minimum load factor, then resume.');
            exit;
          end if;
          continue;
        end if;
      else
        v_sales := jsonb_build_object('pax', 0, 'cargo_kg', 0, 'pax_revenue_cents', 0, 'cargo_revenue_cents', 0);
      end if;

      select * into o from public.airports where id = ac.location_airport_id;
      select * into d from public.airports where id = v_to;
      q := game.flight_quote(m, s, game.distance_km(o.lat, o.lon, d.lat, d.lon)::numeric, (v_sales->>'pax')::int,
             (v_sales->>'cargo_kg')::int, ac.seats, ac.cargo_kg, o.tier, d.tier, ac.condition_pct, v_kind);
      select cash_cents into v_cash from public.airline_finances where airline_id = r.airline_id;
      if v_cash < (q->>'total_cents')::bigint then
        update public.routes set status = 'suspended', suspended_reason = 'Insufficient cash for operating costs' where id = r.id;
        perform game.notify(r.airline_id, 'route', 'Route suspended (cash)', 'Not enough cash to fuel the next departure.');
        exit;
      end if;
      begin
        f := game.create_flight(ac.id, v_to, v_kind, r.id, v_t, (v_sales->>'pax')::int, (v_sales->>'cargo_kg')::int,
               (v_sales->>'pax_revenue_cents')::bigint + (v_sales->>'cargo_revenue_cents')::bigint, v_sales, false, false);
      exception when others then
        update public.routes set status = 'suspended', suspended_reason = left(sqlerrm, 200) where id = r.id;
        perform game.notify(r.airline_id, 'route', 'Route suspended', left(sqlerrm, 200));
        exit;
      end;
      update public.routes set last_departure_at = v_t, consecutive_cancellations = 0 where id = r.id returning * into r;
      v_n := v_n + 1;
    end loop;
  end loop;
  return v_n;
end $$;

create or replace function game.process_world(p_world uuid, p_trigger text default 'sync', p_budget int default 400)
returns jsonb language plpgsql as $$
declare v_done int := 0; v_dep int := 0; v_per int := 0; f record; v_ev bigint; v_more boolean := false; v_ok boolean;
begin
  -- one reconciler per world at a time; concurrent callers simply skip (row locks still guarantee correctness)
  if not pg_try_advisory_xact_lock(hashtextextended('world:' || p_world::text, 0)) then
    return jsonb_build_object('busy', true);
  end if;
  insert into public.simulation_events (world_id, trigger) values (p_world, p_trigger) returning id into v_ev;

  for f in select id from public.flights where world_id = p_world and status = 'enroute' and arrive_at <= game.now()
            order by arrive_at limit p_budget loop
    v_ok := game.complete_flight(f.id);
    if v_ok then v_done := v_done + 1; end if;
  end loop;

  update public.aircraft set status = 'idle'
   where world_id = p_world and status in ('maintenance', 'delivery') and available_at <= game.now();

  v_dep := game.process_routes(p_world, greatest(p_budget - v_done, 50));
  perform game.return_expired_acmi(p_world);
  v_per := game.process_periodic(p_world);
  if (select coalesce(max(listed_at), 'epoch') from public.market_listings where world_id = p_world) < game.now() - interval '20 minutes'
     or not exists (select 1 from public.market_listings where world_id = p_world and sold_to_airline_id is null) then
    perform game.refresh_market(p_world);
  end if;

  v_more := exists (select 1 from public.flights where world_id = p_world and status = 'enroute' and arrive_at <= game.now());
  update public.simulation_events set finished_at = clock_timestamp(), flights_completed = v_done,
         scheduled_departures = v_dep, periodic_charges = v_per, more_pending = v_more where id = v_ev;
  insert into public.simulation_checkpoints (world_id, last_processed_at, last_trigger) values (p_world, game.now(), p_trigger)
  on conflict (world_id) do update set last_processed_at = excluded.last_processed_at, last_trigger = excluded.last_trigger;
  return jsonb_build_object('flights_completed', v_done, 'scheduled_departures', v_dep, 'periodic_charges', v_per, 'more_pending', v_more);
end $$;

create or replace function public.dispatch_flight(p_airline uuid, p_aircraft uuid, p_dest bigint, p_job_ids bigint[], p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare
  a public.airlines; ac public.aircraft; m public.aircraft_models; d public.airports; s public.world_settings;
  v_prev jsonb; v_pax int := 0; v_cargo int := 0; v_n int; v_rev bigint := 0; v_cons boolean; f public.flights;
  v_jobs bigint[] := coalesce(p_job_ids, '{}'); v_sf int; v_sj int; v_spe int; v_need int; v_take int; v_job record; v_down bigint[] := '{}';
begin
  a := game.require_perm(p_airline, 'dispatch');
  v_prev := game.find_action(p_airline, p_request); if v_prev is not null then return v_prev; end if;
  perform game.process_world(a.world_id, 'dispatch', 200);
  perform game.touch_airline(p_airline);

  select * into ac from public.aircraft where id = p_aircraft and airline_id = p_airline for update;
  if not found then raise exception 'aircraft_not_found'; end if;
  if ac.status <> 'idle' then raise exception 'aircraft_not_available: status is %', ac.status; end if;
  if ac.available_at > game.now() then raise exception 'aircraft_turnaround_in_progress until %', ac.available_at; end if;
  if ac.route_id is not null then raise exception 'aircraft_assigned_to_scheduled_route'; end if;
  select * into m from public.aircraft_models where id = ac.model_id;
  if ac.ownership <> 'acmi' and ac.hours_since_check >= m.mx_interval_h * 1.2 then raise exception 'aircraft_grounded: maintenance overdue'; end if;
  if ac.ownership = 'acmi' and ac.acmi_end_at <= game.now() then raise exception 'acmi_lease_ended'; end if;
  if p_dest = ac.location_airport_id then raise exception 'destination_equals_origin'; end if;
  select * into d from public.airports where id = p_dest;
  if not found then raise exception 'unknown_destination'; end if;
  if not exists (select 1 from public.airport_access where airline_id = p_airline and airport_id = p_dest) then
    raise exception 'destination_not_in_network: open a station there first';
  end if;
  if m.runway_class > d.max_runway_class then
    raise exception 'destination_incompatible: % needs compatibility class %, airport supports %', m.model, m.runway_class, d.max_runway_class;
  end if;
  select * into s from public.world_settings where world_id = a.world_id;

  if cardinality(v_jobs) > 0 then
    if (select count(distinct x) from unnest(v_jobs) x) <> cardinality(v_jobs) then raise exception 'duplicate_jobs'; end if;
    -- lock jobs; any job taken by someone else in the meantime aborts the whole dispatch
    select count(*), coalesce(sum(quantity) filter (where kind = 'pax'), 0), coalesce(sum(weight_kg) filter (where kind = 'cargo'), 0)
      into v_n, v_pax, v_cargo
      from (select * from public.jobs where id = any(v_jobs) and world_id = a.world_id and current_airport_id = ac.location_airport_id
              and ((status = 'available' and expires_at > game.now()) or (status = 'held' and holder_airline_id = p_airline))
            for update) j;
    if v_n <> cardinality(v_jobs) then raise exception 'jobs_unavailable: some jobs were taken or expired, refresh the list'; end if;
    if v_pax > ac.seats then raise exception 'passenger_capacity_exceeded: % / % seats', v_pax, ac.seats; end if;
    -- cabin classes: premium passengers take a seat in their class (or better) when one is free;
    -- otherwise they fly in a lower cabin and pay only the economy fare.
    v_sf := ac.seats_f; v_sj := ac.seats_j; v_spe := ac.seats_pe;
    for v_job in select id, pax_class, quantity from public.jobs where id = any(v_jobs) and kind = 'pax' and pax_class <> 'economy'
                 order by case pax_class when 'first' then 1 when 'business' then 2 else 3 end, payout_cents desc loop
      v_need := v_job.quantity;
      if v_job.pax_class = 'first' and v_sf >= v_need then v_sf := v_sf - v_need; v_need := 0;
      elsif v_job.pax_class = 'business' and v_sj + v_sf >= v_need then
        v_take := least(v_sj, v_need); v_sj := v_sj - v_take; v_need := v_need - v_take;
        v_sf := v_sf - v_need; v_need := 0;
      elsif v_job.pax_class = 'premium_economy' and v_spe + v_sj + v_sf >= v_need then
        v_take := least(v_spe, v_need); v_spe := v_spe - v_take; v_need := v_need - v_take;
        v_take := least(v_sj, v_need); v_sj := v_sj - v_take; v_need := v_need - v_take;
        v_sf := v_sf - v_need; v_need := 0;
      end if;
      if v_need > 0 then v_down := v_down || v_job.id; end if;
    end loop;
    if v_cargo > ac.cargo_kg then raise exception 'cargo_capacity_exceeded: % / % kg', v_cargo, ac.cargo_kg; end if;
    select coalesce(sum(round(payout_cents * case when id = any(v_down) then 1.0 / case pax_class when 'premium_economy' then 1.6
             when 'business' then 3.0 when 'first' then 5.0 else 1 end else 1 end)), 0)
      into v_rev from public.jobs where id = any(v_jobs) and dest_id = p_dest;
    v_cons := not exists (select 1 from public.jobs where id = any(v_jobs) and dest_id <> p_dest)
              and ((ac.seats > 0 and v_pax = ac.seats) or (ac.seats = 0 and v_cargo >= ac.cargo_kg * 0.95));
    if v_cons then v_rev := round(v_rev * (1 + s.consolidation_bonus)); end if;
  else
    v_cons := false;
  end if;

  f := game.create_flight(ac.id, p_dest, case when cardinality(v_jobs) = 0 then 'reposition' else 'manual' end, null,
         game.now(), v_pax, v_cargo, v_rev, jsonb_build_object('jobs', cardinality(v_jobs)), v_cons, false);
  if cardinality(v_jobs) > 0 then
    update public.jobs set status = 'in_flight', flight_id = f.id, holder_airline_id = p_airline where id = any(v_jobs);
    insert into public.flight_manifest (flight_id, job_id, world_id, kind, quantity, weight_kg, final_dest_id, fare_factor)
    select f.id, id, world_id, kind, quantity, weight_kg, dest_id,
           case when id = any(v_down) then 1.0 / case pax_class when 'premium_economy' then 1.6 when 'business' then 3.0
                when 'first' then 5.0 else 1 end else 1 end
      from public.jobs where id = any(v_jobs);
  end if;
  return game.save_action(p_airline, p_request, 'dispatch_flight', jsonb_build_object(
    'flight_id', f.id, 'depart_at', f.depart_at, 'arrive_at', f.arrive_at, 'expected_revenue_cents', v_rev,
    'consolidated', v_cons, 'pax', v_pax, 'cargo_kg', v_cargo, 'downgraded_jobs', cardinality(v_down)));
end $$;

create or replace function public.sell_aircraft(p_airline uuid, p_aircraft uuid, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; ac public.aircraft; m public.aircraft_models; s public.world_settings; v_prev jsonb; v_value bigint;
begin
  a := game.require_perm(p_airline, 'fleet');
  v_prev := game.find_action(p_airline, p_request); if v_prev is not null then return v_prev; end if;
  perform game.process_world(a.world_id, 'sell', 200);
  select * into ac from public.aircraft where id = p_aircraft and airline_id = p_airline for update;
  if not found then raise exception 'aircraft_not_found'; end if;
  if ac.status <> 'idle' then raise exception 'aircraft_busy: only idle aircraft on the ground can be sold'; end if;
  if ac.route_id is not null then raise exception 'aircraft_assigned_to_route: remove it from the route first'; end if;
  select * into m from public.aircraft_models where id = ac.model_id;
  select * into s from public.world_settings where world_id = a.world_id;
  if ac.ownership = 'acmi' then
    update public.aircraft set status = 'returned', disposed_at = now() where id = ac.id;
    insert into public.aircraft_history (world_id, aircraft_id, airline_id, event) values (a.world_id, ac.id, p_airline, 'acmi_returned_early');
    return game.save_action(p_airline, p_request, 'return_acmi', jsonb_build_object('aircraft_id', ac.id, 'returned', true));
  end if;
  if ac.ownership = 'leased' then
    update public.aircraft set status = 'returned', disposed_at = now() where id = ac.id;
    update public.leases set status = 'returned', ended_at = now() where aircraft_id = ac.id and status = 'active';
    insert into public.aircraft_history (world_id, aircraft_id, airline_id, event) values (a.world_id, ac.id, p_airline, 'lease_returned');
    return game.save_action(p_airline, p_request, 'return_lease', jsonb_build_object('aircraft_id', ac.id, 'returned', true));
  end if;
  v_value := round(game.aircraft_value_cents(m, s, ac.built_year, game.world_year(a.world_id), ac.condition_pct) * 0.9);
  perform game.post_ledger(p_airline, v_value, 'aircraft_sale', 'asset_sale', 'sale:' || ac.id, 'aircraft', ac.id::text, ac.registration);
  update public.aircraft set status = 'sold', disposed_at = now() where id = ac.id;
  update public.aircraft_financials set sale_proceeds_cents = v_value where aircraft_id = ac.id;
  insert into public.aircraft_history (world_id, aircraft_id, airline_id, event, details)
  values (a.world_id, ac.id, p_airline, 'sold', jsonb_build_object('proceeds_cents', v_value));
  return game.save_action(p_airline, p_request, 'sell_aircraft', jsonb_build_object('aircraft_id', ac.id, 'proceeds_cents', v_value));
end $$;

-- ---------------------------------------------------------------- cabin helpers
-- Seat "units": an economy seat uses 1 unit of the aircraft's maximum (seats_max),
-- premium economy 1.3, business 2.5, first 4.5. Simulated layout rule.
create or replace function game.cabin_units(y int, pe int, j int, f int) returns numeric
language sql immutable as $$ select y + 1.3 * pe + 2.5 * j + 4.5 * f $$;

create or replace function game.allowed_classes(p_category text) returns text[]
language sql immutable as $$
  select case p_category
    when 'widebody' then array['economy','premium_economy','business','first']
    when 'narrowbody' then array['economy','premium_economy','business']
    when 'regional_jet' then array['economy','premium_economy','business']
    when 'freighter' then array[]::text[]
    else array['economy'] end;
$$;

create or replace function public.reconfigure_cabin(p_airline uuid, p_aircraft uuid, p_y int, p_pe int, p_j int, p_f int, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; ac public.aircraft; m public.aircraft_models; s public.world_settings; v_prev jsonb;
        v_allowed text[]; v_cost bigint; v_hours numeric; v_changed int; v_end timestamptz;
begin
  a := game.require_perm(p_airline, 'fleet');
  v_prev := game.find_action(p_airline, p_request); if v_prev is not null then return v_prev; end if;
  perform game.process_world(a.world_id, 'cabin', 200);
  perform game.touch_airline(p_airline);
  select * into ac from public.aircraft where id = p_aircraft and airline_id = p_airline for update;
  if not found then raise exception 'aircraft_not_found'; end if;
  if ac.ownership = 'acmi' then raise exception 'not_allowed_on_acmi: wet-leased aircraft keep the operator''s cabin'; end if;
  if ac.status <> 'idle' or ac.available_at > game.now() then raise exception 'aircraft_not_available: must be idle on the ground'; end if;
  select * into m from public.aircraft_models where id = ac.model_id;
  select * into s from public.world_settings where world_id = a.world_id;
  if least(p_y, p_pe, p_j, p_f) < 0 then raise exception 'invalid_cabin'; end if;
  v_allowed := game.allowed_classes(m.category);
  if (p_pe > 0 and not 'premium_economy' = any(v_allowed)) or (p_j > 0 and not 'business' = any(v_allowed))
     or (p_f > 0 and not 'first' = any(v_allowed)) then
    raise exception 'class_not_available_on_%: allowed %', m.category, array_to_string(v_allowed, ', ');
  end if;
  if m.seats = 0 then raise exception 'freighters_have_no_cabin'; end if;
  if p_y + p_pe + p_j + p_f < 1 then raise exception 'cabin_needs_at_least_one_seat'; end if;
  if game.cabin_units(p_y, p_pe, p_j, p_f) > m.seats_max then
    raise exception 'cabin_too_big: uses % of % seat units', game.cabin_units(p_y, p_pe, p_j, p_f), m.seats_max;
  end if;
  v_changed := abs(p_y - ac.seats_y) + abs(p_pe - ac.seats_pe) + abs(p_j - ac.seats_j) + abs(p_f - ac.seats_f);
  if v_changed = 0 then raise exception 'no_change'; end if;
  v_cost := round((abs(p_y - ac.seats_y) * 80000 + abs(p_pe - ac.seats_pe) * 250000
                   + abs(p_j - ac.seats_j) * 900000 + abs(p_f - ac.seats_f) * 2000000) * (s.price_scale / 0.10));
  v_hours := least(72, 12 + 0.2 * v_changed);
  v_end := game.now() + game.real_interval(a.world_id, (v_hours * 60)::numeric);
  perform game.post_ledger(p_airline, -v_cost, 'cabin_reconfiguration', 'capex', 'cabin:' || coalesce(p_request::text, gen_random_uuid()::text),
    'aircraft', ac.id::text, ac.registration, null, false);
  update public.aircraft set seats_y = p_y, seats_pe = p_pe, seats_j = p_j, seats_f = p_f, seats = p_y + p_pe + p_j + p_f,
         status = 'maintenance', available_at = v_end where id = ac.id;
  insert into public.aircraft_history (world_id, aircraft_id, airline_id, event, details)
  values (a.world_id, ac.id, p_airline, 'cabin_reconfigured', jsonb_build_object('y', p_y, 'pe', p_pe, 'j', p_j, 'f', p_f, 'cost_cents', v_cost));
  return game.save_action(p_airline, p_request, 'reconfigure_cabin', jsonb_build_object('cost_cents', v_cost, 'ready_at', v_end, 'downtime_game_hours', v_hours));
end $$;

create or replace function public.upgrade_interior(p_airline uuid, p_aircraft uuid, p_level int, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; ac public.aircraft; m public.aircraft_models; s public.world_settings; v_prev jsonb;
        v_cost bigint; v_hours numeric; v_end timestamptz;
begin
  a := game.require_perm(p_airline, 'fleet');
  v_prev := game.find_action(p_airline, p_request); if v_prev is not null then return v_prev; end if;
  perform game.process_world(a.world_id, 'interior', 200);
  perform game.touch_airline(p_airline);
  select * into ac from public.aircraft where id = p_aircraft and airline_id = p_airline for update;
  if not found then raise exception 'aircraft_not_found'; end if;
  if ac.ownership = 'acmi' then raise exception 'not_allowed_on_acmi'; end if;
  if ac.seats = 0 then raise exception 'freighters_have_no_cabin'; end if;
  if p_level not in (1, 2) or p_level <= ac.interior_level then raise exception 'invalid_level: choose a higher interior level (1 Comfort, 2 Premium)'; end if;
  if ac.status <> 'idle' or ac.available_at > game.now() then raise exception 'aircraft_not_available: must be idle on the ground'; end if;
  select * into m from public.aircraft_models where id = ac.model_id;
  select * into s from public.world_settings where world_id = a.world_id;
  v_cost := round(m.seats_max * 60000 * (p_level - ac.interior_level) * (1 + 0.5 * (p_level - 1)) * (s.price_scale / 0.10));
  v_hours := 24 * (p_level - ac.interior_level);
  v_end := game.now() + game.real_interval(a.world_id, (v_hours * 60)::numeric);
  perform game.post_ledger(p_airline, -v_cost, 'interior_upgrade', 'capex', 'interior:' || coalesce(p_request::text, gen_random_uuid()::text),
    'aircraft', ac.id::text, ac.registration, null, false);
  update public.aircraft set interior_level = p_level, status = 'maintenance', available_at = v_end,
         condition_pct = least(100, condition_pct + 5) where id = ac.id;
  insert into public.aircraft_history (world_id, aircraft_id, airline_id, event, details)
  values (a.world_id, ac.id, p_airline, 'interior_upgraded', jsonb_build_object('level', p_level, 'cost_cents', v_cost));
  return game.save_action(p_airline, p_request, 'upgrade_interior', jsonb_build_object('cost_cents', v_cost, 'ready_at', v_end));
end $$;

-- ---------------------------------------------------------------- ACMI (wet lease: aircraft, crew, maintenance, insurance)
create or replace function game.acmi_daily_cents(m public.aircraft_models, s public.world_settings) returns bigint
language sql immutable as $$
  select round(game.aircraft_value_cents(m, s, 2020, 2026, 85) * 0.0025
               + 8 * (m.mx_cost_bh_usd * 100 * s.maintenance_multiplier
                      + m.crew_cockpit * game.crew_rate_mult(m.category) * s.crew_cockpit_cents_per_h
                      + m.crew_cabin * s.crew_cabin_cents_per_h))::bigint;
$$;

create or replace function public.acmi_quote(p_airline uuid, p_model text, p_days int)
returns jsonb language plpgsql stable security definer set search_path = public, game as $$
declare a public.airlines; m public.aircraft_models; s public.world_settings; v_daily bigint;
begin
  perform game.require_user();
  if not game.is_airline_member(p_airline) then raise exception 'not_authorized_for_airline' using errcode = '42501'; end if;
  select * into a from public.airlines where id = p_airline;
  select * into m from public.aircraft_models where id = p_model;
  select * into s from public.world_settings where world_id = a.world_id;
  v_daily := game.acmi_daily_cents(m, s);
  return jsonb_build_object('model_id', m.id, 'daily_cents', v_daily, 'days', p_days, 'total_cents', v_daily * p_days,
    'allowed', m.unlock_level <= a.level + 1, 'unlock_level', m.unlock_level,
    'note', 'Paid up front. Crew and maintenance are included, so flights only pay fuel, landing and handling. The aircraft returns automatically when the term ends.');
end $$;

create or replace function public.acmi_lease(p_airline uuid, p_model text, p_days int, p_airport bigint, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; m public.aircraft_models; s public.world_settings; ap public.airports; v_prev jsonb;
        v_daily bigint; ac public.aircraft; v_end timestamptz;
begin
  a := game.require_perm(p_airline, 'fleet');
  v_prev := game.find_action(p_airline, p_request); if v_prev is not null then return v_prev; end if;
  perform game.process_world(a.world_id, 'acmi', 200);
  perform game.touch_airline(p_airline);
  select * into a from public.airlines where id = p_airline;
  if p_days not in (3, 7, 14, 30) then raise exception 'invalid_term: 3, 7, 14 or 30 game days'; end if;
  select * into m from public.aircraft_models where id = p_model;
  if not found then raise exception 'unknown_model'; end if;
  if m.unlock_level > a.level + 1 then
    raise exception 'company_level_too_low: ACMI allows aircraft up to one level above yours (% needs level %)', m.model, m.unlock_level;
  end if;
  select * into ap from public.airports where id = p_airport;
  if not exists (select 1 from public.airport_access where airline_id = p_airline and airport_id = p_airport) then
    raise exception 'delivery_airport_not_in_network';
  end if;
  if m.runway_class > ap.max_runway_class then raise exception 'delivery_airport_incompatible with %', m.model; end if;
  select * into s from public.world_settings where world_id = a.world_id;
  v_daily := game.acmi_daily_cents(m, s);
  perform game.post_ledger(p_airline, -(v_daily * p_days), 'acmi_lease', 'opex', 'acmi:' || coalesce(p_request::text, gen_random_uuid()::text),
    'aircraft_model', m.id, m.model || ' ACMI ' || p_days || ' days', null, false);
  v_end := game.now() + game.real_interval(a.world_id, (p_days * 1440)::numeric);
  ac := game.add_aircraft(p_airline, m.id, 'acmi', game.world_year(a.world_id) - 8, 85, 20000, 15000, p_airport,
          game.now() + game.real_interval(a.world_id, 360), 'delivery', 0);
  update public.aircraft set acmi_end_at = v_end, acmi_daily_cents = v_daily where id = ac.id;
  return game.save_action(p_airline, p_request, 'acmi_lease', jsonb_build_object('aircraft_id', ac.id, 'registration', ac.registration,
    'total_cents', v_daily * p_days, 'ends_at', v_end, 'delivered_at', ac.available_at));
end $$;

create or replace function game.return_expired_acmi(p_world uuid) returns int
language plpgsql as $$
declare x record; v_n int := 0;
begin
  for x in select * from public.aircraft where world_id = p_world and ownership = 'acmi' and acmi_end_at <= game.now()
            and status in ('idle', 'maintenance', 'delivery') for update loop
    update public.routes set status = 'suspended', suspended_reason = 'ACMI lease ended - assign another aircraft', aircraft_id = null
     where aircraft_id = x.id;
    update public.aircraft set status = 'returned', disposed_at = now(), route_id = null where id = x.id;
    insert into public.aircraft_history (world_id, aircraft_id, airline_id, event) values (p_world, x.id, x.airline_id, 'acmi_returned');
    perform game.notify(x.airline_id, 'fleet', 'ACMI lease ended', x.registration || ' was returned to its operator.');
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

-- ---------------------------------------------------------------- privileges
revoke execute on all functions in schema game from public;
do $$ begin
  execute 'revoke execute on all functions in schema game from anon, authenticated';
exception when undefined_object then null; end $$;
grant execute on function game.is_world_member(uuid), game.is_airline_member(uuid), game.shares_world_with(uuid) to authenticated;
do $$
declare f text;
begin
  foreach f in array array['public.reconfigure_cabin(uuid, uuid, int, int, int, int, uuid)', 'public.upgrade_interior(uuid, uuid, int, uuid)',
                           'public.acmi_quote(uuid, text, int)', 'public.acmi_lease(uuid, text, int, bigint, uuid)'] loop
    execute format('revoke execute on function %s from public', f);
    begin execute format('revoke execute on function %s from anon', f); exception when undefined_object then null; end;
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

insert into public.schema_migrations_app (version, note) values ('20261210000100', 'unlocked-only jobs, faster refresh, cabins, interiors, ACMI') on conflict do nothing;
