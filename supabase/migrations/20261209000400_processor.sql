-- =============================================================================
-- Simulation processor: ledger, notifications, flight completion, job generation,
-- scheduled routes, periodic charges, world reconciliation.
-- Every function here is idempotent: running it twice produces no extra effects.
-- =============================================================================

-- ------------------------------------------------------------------ ledger
-- Posts one cash movement exactly once. Returns false if the key was already posted.
create or replace function game.post_ledger(
  p_airline uuid, p_amount bigint, p_category text, p_kind text, p_key text,
  p_ref_type text default null, p_ref_id text default null, p_memo text default null,
  p_occurred_at timestamptz default null, p_allow_negative boolean default true)
returns boolean language plpgsql as $$
declare v_fin public.airline_finances; v_new bigint; v_id bigint; v_day date; v_world uuid;
begin
  if p_amount = 0 then return true; end if;
  select * into v_fin from public.airline_finances where airline_id = p_airline for update;
  if not found then raise exception 'airline finances missing'; end if;
  v_new := v_fin.cash_cents + p_amount;
  if p_amount < 0 and not p_allow_negative and v_new < 0 then
    raise exception 'insufficient_funds: need %, have %', -p_amount, v_fin.cash_cents using errcode = 'P0001';
  end if;
  insert into public.ledger_entries (world_id, airline_id, occurred_at, category, kind, amount_cents,
    balance_after_cents, ref_type, ref_id, memo, idempotency_key)
  values (v_fin.world_id, p_airline, coalesce(p_occurred_at, game.now()), p_category, p_kind, p_amount,
    v_new, p_ref_type, p_ref_id, p_memo, p_key)
  on conflict (idempotency_key) do nothing
  returning id into v_id;
  if v_id is null then return false; end if;
  update public.airline_finances set
    cash_cents = v_new,
    lifetime_revenue_cents = lifetime_revenue_cents + case when p_kind = 'revenue' then p_amount else 0 end,
    lifetime_opex_cents = lifetime_opex_cents + case when p_kind = 'opex' then -p_amount else 0 end,
    lifetime_capex_cents = lifetime_capex_cents + case when p_kind = 'capex' then -p_amount else 0 end,
    updated_at = now()
  where airline_id = p_airline;
  v_world := v_fin.world_id;
  v_day := (game.game_time(v_world, coalesce(p_occurred_at, game.now())) at time zone 'UTC')::date;
  insert into public.daily_stats (airline_id, world_id, game_day, revenue_cents, opex_cents, cash_end_cents)
  values (p_airline, v_world, v_day,
          case when p_kind = 'revenue' then p_amount else 0 end,
          case when p_kind = 'opex' then -p_amount else 0 end, v_new)
  on conflict (airline_id, game_day) do update set
    revenue_cents = daily_stats.revenue_cents + excluded.revenue_cents,
    opex_cents = daily_stats.opex_cents + excluded.opex_cents,
    cash_end_cents = excluded.cash_end_cents;
  return true;
end $$;

create or replace function game.notify(p_airline uuid, p_kind text, p_title text, p_body text default null)
returns void language sql as $$
  insert into public.notifications (world_id, airline_id, kind, title, body)
  select world_id, id, p_kind, p_title, p_body from public.airlines where id = p_airline;
$$;

create or replace function game.activity(p_world uuid, p_airline uuid, p_kind text, p_message text, p_data jsonb default '{}')
returns void language sql as $$
  insert into public.world_activity (world_id, airline_id, kind, message, data) values (p_world, p_airline, p_kind, p_message, p_data);
$$;

create or replace function game.award(p_airline uuid, p_code text, p_title text) returns void
language plpgsql as $$
declare v_world uuid; v_name text; v_rows int;
begin
  select world_id, name into v_world, v_name from public.airlines where id = p_airline;
  insert into public.achievements (airline_id, world_id, code) values (p_airline, v_world, p_code) on conflict do nothing;
  get diagnostics v_rows = row_count;
  if v_rows > 0 then
    perform game.notify(p_airline, 'achievement', 'Achievement unlocked: ' || p_title);
    perform game.activity(v_world, p_airline, 'milestone', v_name || ' - ' || p_title, jsonb_build_object('code', p_code));
  end if;
end $$;

create or replace function game.add_xp(p_airline uuid, p_xp bigint) returns void
language plpgsql as $$
declare v_old int; v_new int; v_world uuid; v_name text;
begin
  update public.airlines a set xp = a.xp + greatest(0, round(p_xp * s.xp_multiplier)::bigint)
    from public.world_settings s where a.id = p_airline and s.world_id = a.world_id
    returning a.level, game.level_for_xp(a.xp), a.world_id, a.name into v_old, v_new, v_world, v_name;
  if v_new > v_old then
    update public.airlines set level = v_new where id = p_airline;
    perform game.notify(p_airline, 'level', 'Company level ' || v_new || ' reached',
      'New aircraft, airports and features may now be available.');
    perform game.activity(v_world, p_airline, 'milestone', v_name || ' reached company level ' || v_new);
  end if;
end $$;

create or replace function game.adjust_reputation(p_airline uuid, p_delta numeric) returns void
language sql as $$
  update public.airlines set reputation = least(100, greatest(0, reputation + p_delta)) where id = p_airline;
$$;

-- Simulation horizon: an airline whose players have been away longer than the
-- world's offline limit is frozen at last_seen + limit (no flights, no costs).
create or replace function game.airline_horizon(p_airline uuid) returns timestamptz
language sql stable as $$
  select least(game.now(), a.last_seen_at + make_interval(hours => s.offline_limit_hours))
    from public.airlines a join public.world_settings s on s.world_id = a.world_id where a.id = p_airline;
$$;

-- ------------------------------------------------------------------ flight completion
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
        v_pay := round(j.payout_cents * v_bonus * case when v_late then 0.7 else 1 end);
        update public.jobs set status = 'delivered', delivered_at = f.arrive_at, current_airport_id = f.dest_id,
               paid_cents = v_pay, legs = legs + 1 where id = j.id;
        if j.kind = 'pax' then v_pax_rev := v_pax_rev + v_pay; else v_cargo_rev := v_cargo_rev + v_pay; end if;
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

-- ------------------------------------------------------------------ job generation
-- Jobs are persisted the moment they are generated, so reloading a page can never
-- re-roll them. Generation is bounded (max 6 slots of catch-up, airport cap).
create or replace function game.generate_jobs(p_world uuid, p_airport bigint) returns integer
language plpgsql as $$
declare
  s public.world_settings; o public.airports; v_state public.market_demand; v_cur bigint;
  v_slots int; v_open int; v_cap int; v_made int := 0; i int; k int; v_n numeric; v_count int;
  v_band text; v_lo numeric; v_hi numeric; v_dest bigint; v_dist numeric; v_r numeric;
  v_class text; v_group int; v_type text; v_kg int; v_hours numeric; v_pay bigint; v_kind text; x int;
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
        -- distance band by origin importance
        v_r := random();
        v_band := case
          when o.tier <= 2 then case when v_r < 0.8 then 'short' else 'medium' end
          when o.tier = 3 then case when v_r < 0.6 then 'short' when v_r < 0.95 then 'medium' else 'long' end
          when o.tier = 4 then case when v_r < 0.5 then 'short' when v_r < 0.85 then 'medium' when v_r < 0.97 then 'long' else 'ultra' end
          else case when v_r < 0.35 then 'short' when v_r < 0.65 then 'medium' when v_r < 0.85 then 'long' else 'ultra' end end;
        v_lo := case v_band when 'short' then 30 when 'medium' then 600 when 'long' then 2500 else 5000 end;
        v_hi := case v_band when 'short' then 800 when 'medium' then 2500 when 'long' then 5000 else 15000 end;
        if o.tier <= 2 and v_band = 'medium' then v_hi := 1500; end if;
        -- (airports that any airline in this world serves are 12x more likely destinations,
        --  so starting airlines see plenty of jobs they can actually fly)

        select c.id, c.d into v_dest, v_dist from (
          select a.id, a.tier, game.distance_km(o.lat, o.lon, a.lat, a.lon) as d,
                 exists (select 1 from public.airport_access x where x.world_id = p_world and x.airport_id = a.id) as acc
            from public.airports a
           where a.id <> o.id and a.max_runway_class > 0
             and (a.network or a.id in (select airport_id from public.airport_access where world_id = p_world))
             and a.lat between o.lat - v_hi / 111.0 and o.lat + v_hi / 111.0
        ) c
        where c.d between v_lo and v_hi
        order by ln(greatest(random(), 1e-12)) / (game.tier_const('dest_weight', c.tier) * case when c.acc then 12 else 1 end) desc
        limit 1;
        if v_dest is null then
          select a.id, game.distance_km(o.lat, o.lon, a.lat, a.lon) into v_dest, v_dist
            from public.airports a where a.network and a.id <> o.id and a.max_runway_class > 0
           order by game.distance_km(o.lat, o.lon, a.lat, a.lon) offset floor(random() * 5)::int limit 1;
        end if;
        continue when v_dest is null or v_dist < 10;

        if v_kind = 'pax' then
          v_r := random();
          v_class := case when o.tier <= 3 then case when v_r < 0.9 then 'economy' else 'premium_economy' end
                          else case when v_r < 0.75 then 'economy' when v_r < 0.87 then 'premium_economy'
                                    when v_r < 0.97 then 'business' else 'first' end end;
          v_group := 1 + floor(power(random(), 2) * game.tier_const('job_max_group', o.tier))::int;
          if v_class in ('business', 'first') then v_group := greatest(1, v_group / 4); end if;
          v_hours := case when v_class = 'economy' then 36 + random() * 60 else 18 + random() * 30 end;
          v_pay := round(game.fare_cents(s, v_dist::numeric, v_class) * v_group * (0.9 + random() * 0.2));
          insert into public.jobs (world_id, kind, pax_class, quantity, origin_id, dest_id, current_airport_id,
            distance_km, payout_cents, expires_at)
          values (p_world, 'pax', v_class, v_group, o.id, v_dest, o.id, round(v_dist::numeric, 2), v_pay,
            game.now() + game.real_interval(p_world, v_hours * 60));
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
          v_hours := case v_type when 'express' then 12 + random() * 12 when 'perishable' then 18 + random() * 18
                       when 'high_value' then 24 + random() * 48 when 'mail' then 24 + random() * 48 else 48 + random() * 96 end;
          v_pay := round(game.cargo_cents(s, v_dist::numeric, v_kg, v_type) * (0.9 + random() * 0.2));
          insert into public.jobs (world_id, kind, cargo_type, weight_kg, origin_id, dest_id, current_airport_id,
            distance_km, payout_cents, expires_at)
          values (p_world, 'cargo', v_type, v_kg, o.id, v_dest, o.id, round(v_dist::numeric, 2), v_pay,
            game.now() + game.real_interval(p_world, v_hours * 60));
        end if;
        v_open := v_open + 1; v_made := v_made + 1;
      end loop;
    end loop;
  end loop;

  update public.market_demand set last_slot = v_cur, updated_at = now() where world_id = p_world and airport_id = p_airport;
  return v_made;
end $$;

-- ------------------------------------------------------------------ scheduled-route ticket sales
-- Shared market: every active route on the same airport pair (either direction, any
-- airline) splits one finite daily demand. Returns pax/cargo sold for one departure.
create or replace function game.route_sales(p_route uuid, p_from bigint, p_to bigint, p_dep timestamptz)
returns jsonb language plpgsql as $$
declare
  r public.routes; s public.world_settings; ao public.airports; ad public.airports; v_km numeric;
  v_D numeric; v_ref bigint; v_att_mine numeric := 0; v_att_all numeric := 0; v_deps_mine numeric := 1;
  c record; v_pf numeric; v_rep numeric; v_att numeric; v_deps numeric; v_share numeric;
  v_pax int; v_cargo int; v_seats int; v_cap int; v_noise numeric; v_fare bigint;
begin
  select * into r from public.routes where id = p_route;
  select * into s from public.world_settings where world_id = r.world_id;
  select * into ao from public.airports where id = p_from;
  select * into ad from public.airports where id = p_to;
  v_km := game.distance_km(ao.lat, ao.lon, ad.lat, ad.lon);
  v_D := game.od_daily_demand(s, ao.tier, ad.tier, v_km, game.game_time(r.world_id, p_dep));
  v_ref := game.fare_cents(s, v_km, 'economy');

  for c in
    select ro.id, ro.fare_cents, ac.seats, ac.cargo_kg, m.cruise_kmh, m.category, m.turnaround_min, a.reputation,
           ro.min_departure_interval_game_min
      from public.routes ro
      join public.aircraft ac on ac.id = ro.aircraft_id
      join public.aircraft_models m on m.id = ac.model_id
      join public.airlines a on a.id = ro.airline_id
     where ro.world_id = r.world_id and ro.status = 'active'
       and ((ro.origin_id = r.origin_id and ro.dest_id = r.dest_id) or (ro.origin_id = r.dest_id and ro.dest_id = r.origin_id))
  loop
    v_pf := least(1.6, greatest(0.15, power(v_ref::numeric / greatest(c.fare_cents, 1), 1.3)));
    v_rep := 0.7 + 0.6 * c.reputation / 100;
    -- departures per day per direction for this competitor
    v_deps := 1440.0 / (2 * (v_km / c.cruise_kmh * 60 + game.climb_descent_min(c.category) + game.taxi_min(c.category) + c.turnaround_min));
    if c.min_departure_interval_game_min is not null then
      v_deps := least(v_deps, 1440.0 / greatest(c.min_departure_interval_game_min, 30));
    end if;
    v_att := greatest(c.seats, c.cargo_kg / 100) * v_deps * v_pf * v_rep;
    v_att_all := v_att_all + v_att;
    if c.id = r.id then v_att_mine := v_att; v_deps_mine := greatest(v_deps, 0.1); end if;
  end loop;

  select ac.seats, ac.cargo_kg into v_seats, v_cap from public.aircraft ac where ac.id = r.aircraft_id;
  v_share := case when v_att_all > 0 then v_att_mine / v_att_all else 1 end;
  v_pf := least(1.6, greatest(0.15, power(v_ref::numeric / greatest(r.fare_cents, 1), 1.3)));
  select 0.7 + 0.6 * reputation / 100 into v_rep from public.airlines where id = r.airline_id;
  v_noise := 0.85 + random() * 0.3;
  v_pax := least(v_seats, floor(v_D * v_share * v_pf * v_rep / v_deps_mine * v_noise))::int;
  v_cargo := case when r.cargo_enabled then
               least(v_cap, floor(v_D * 20 * s.cargo_demand_multiplier * v_share / v_deps_mine * (0.85 + random() * 0.3)))::int
             else 0 end;
  -- freighters on scheduled routes carry cargo demand scaled to the market
  if v_seats = 0 then
    v_cargo := least(v_cap, floor(v_D * 120 * s.cargo_demand_multiplier * v_share / v_deps_mine * (0.85 + random() * 0.3)))::int;
  end if;
  v_fare := r.fare_cents;
  return jsonb_build_object('pax', greatest(v_pax, 0), 'cargo_kg', greatest(v_cargo, 0),
    'pax_revenue_cents', greatest(v_pax, 0) * v_fare,
    'cargo_revenue_cents', game.cargo_cents(s, v_km, greatest(v_cargo, 0), 'standard'),
    'daily_demand', round(v_D, 1), 'share', round(v_share, 3), 'distance_km', round(v_km, 1));
end $$;

-- ------------------------------------------------------------------ flight creation (shared by manual + scheduled)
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

-- ------------------------------------------------------------------ maintenance
create or replace function game.begin_maintenance(p_aircraft uuid, p_start timestamptz, p_allow_negative boolean)
returns bigint language plpgsql as $$
declare ac public.aircraft; m public.aircraft_models; s public.world_settings; v_cost bigint; v_end timestamptz;
begin
  select * into ac from public.aircraft where id = p_aircraft for update;
  select * into m from public.aircraft_models where id = ac.model_id;
  select * into s from public.world_settings where world_id = ac.world_id;
  v_cost := round((greatest(ac.hours_since_check, 10) * m.mx_cost_bh_usd * 100 * 1.5 + m.mtow_kg * 5)
                  * s.maintenance_multiplier * (1 + (100 - ac.condition_pct) / 150));
  v_end := p_start + game.real_interval(ac.world_id, m.mx_downtime_h * 60);
  perform game.post_ledger(ac.airline_id, -v_cost, 'maintenance_check', 'opex',
    'mx:' || ac.id || ':' || ac.total_hours, 'aircraft', ac.id::text, 'Scheduled maintenance check', p_start, p_allow_negative);
  insert into public.maintenance_records (world_id, aircraft_id, airline_id, check_type, started_at, completes_at, cost_cents, hours_at_check)
  values (ac.world_id, ac.id, ac.airline_id, 'scheduled_check', p_start, v_end, v_cost, ac.total_hours);
  update public.aircraft set status = 'maintenance', available_at = v_end, hours_since_check = 0,
         condition_pct = least(100, condition_pct + 25) where id = ac.id;
  update public.aircraft_financials set lifetime_cost_cents = lifetime_cost_cents + v_cost where aircraft_id = ac.id;
  return v_cost;
end $$;

-- ------------------------------------------------------------------ scheduled routes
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

      if ac.hours_since_check >= m.mx_interval_h then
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

-- ------------------------------------------------------------------ periodic charges (overhead, loans, leases)
create or replace function game.process_periodic(p_world uuid) returns int
language plpgsql as $$
declare
  a record; v_h timestamptz; v_fin public.airline_finances; v_n int := 0; v_day text; v_fleet_value bigint;
  v_count int; l public.loans; ls public.leases; v_int bigint; v_princ bigint; v_i int; s public.world_settings;
  v_month interval; v_day_iv interval;
begin
  select * into s from public.world_settings where world_id = p_world;
  v_month := game.real_interval(p_world, 30 * 1440);
  v_day_iv := game.real_interval(p_world, 1440);
  for a in select * from public.airlines where world_id = p_world loop
    v_h := game.airline_horizon(a.id);
    select * into v_fin from public.airline_finances where airline_id = a.id for update;
    if v_fin.next_overhead_at is null then
      update public.airline_finances set next_overhead_at = game.now() + v_day_iv where airline_id = a.id;
      continue;
    end if;
    v_i := 0;
    while v_fin.next_overhead_at <= v_h and v_i < 60 loop
      v_i := v_i + 1;
      select count(*), coalesce(sum(game.aircraft_value_cents(m, s, ac.built_year, game.world_year(p_world), ac.condition_pct)), 0)
        into v_count, v_fleet_value
        from public.aircraft ac join public.aircraft_models m on m.id = ac.model_id
       where ac.airline_id = a.id and ac.status not in ('sold', 'returned');
      v_day := to_char(game.game_time(p_world, v_fin.next_overhead_at) at time zone 'UTC', 'YYYY-MM-DD');
      perform game.post_ledger(a.id, -(50000 + v_count * 15000)::bigint, 'administration', 'opex',
        'overhead:' || a.id || ':' || v_day, 'airline', a.id::text, 'Daily administration', v_fin.next_overhead_at);
      perform game.post_ledger(a.id, -round(v_fleet_value * 0.005 / 365)::bigint, 'insurance', 'opex',
        'insurance:' || a.id || ':' || v_day, 'airline', a.id::text, 'Hull & liability insurance', v_fin.next_overhead_at);
      update public.airline_finances set next_overhead_at = next_overhead_at + v_day_iv where airline_id = a.id
        returning * into v_fin;
      v_n := v_n + 1;
    end loop;

    for l in select * from public.loans where airline_id = a.id and status = 'active' and next_payment_at <= v_h for update loop
      v_i := 0;
      while l.next_payment_at <= v_h and l.status = 'active' and v_i < 24 loop
        v_i := v_i + 1;
        v_int := round(l.remaining_cents * l.annual_rate / 12);
        v_princ := least(l.remaining_cents, l.payment_cents - v_int);
        perform game.post_ledger(a.id, -v_int, 'loan_interest', 'opex', 'loan:' || l.id || ':int:' || (l.payments_made + 1), 'loan', l.id::text, null, l.next_payment_at);
        perform game.post_ledger(a.id, -v_princ, 'loan_principal', 'financing', 'loan:' || l.id || ':prin:' || (l.payments_made + 1), 'loan', l.id::text, null, l.next_payment_at);
        update public.loans set remaining_cents = remaining_cents - v_princ, payments_made = payments_made + 1,
               next_payment_at = next_payment_at + v_month,
               status = case when remaining_cents - v_princ <= 0 then 'repaid' else 'active' end
         where id = l.id returning * into l;
        update public.airline_finances set debt_cents = greatest(0, debt_cents - v_princ) where airline_id = a.id;
        v_n := v_n + 1;
      end loop;
    end loop;

    for ls in select * from public.leases where airline_id = a.id and status = 'active' and next_payment_at <= v_h for update loop
      v_i := 0;
      while ls.next_payment_at <= v_h and v_i < 24 loop
        v_i := v_i + 1;
        perform game.post_ledger(a.id, -ls.monthly_cents, 'aircraft_lease', 'opex', 'lease:' || ls.id || ':' || (ls.payments_made + 1), 'lease', ls.id::text, null, ls.next_payment_at);
        update public.leases set payments_made = payments_made + 1, next_payment_at = next_payment_at + v_month
         where id = ls.id returning * into ls;
        v_n := v_n + 1;
      end loop;
    end loop;
  end loop;
  return v_n;
end $$;

-- ------------------------------------------------------------------ used-aircraft market
create or replace function game.refresh_market(p_world uuid) returns int
language plpgsql as $$
declare s public.world_settings; v_open int; v_year int; m public.aircraft_models; v_age int; v_cond numeric;
        v_hours int; v_made int := 0; v_price bigint;
begin
  select * into s from public.world_settings where world_id = p_world;
  delete from public.market_listings where world_id = p_world and sold_to_airline_id is null and expires_at < game.now();
  select count(*) into v_open from public.market_listings where world_id = p_world and sold_to_airline_id is null;
  v_year := game.world_year(p_world);
  while v_open < 36 and v_made < 40 loop
    -- weighted toward accessible (lower unlock level) aircraft
    select * into m from public.aircraft_models
      order by ln(greatest(random(), 1e-12)) / (1.0 / unlock_level) desc limit 1;
    v_age := case when m.production_status = 'in_production'
                  then 1 + floor(random() * least(20, greatest(1, v_year - m.intro_year)))::int
                  else greatest(3, floor(random() * greatest(4, v_year - m.intro_year - 2))::int + 2) end;
    v_age := least(v_age, greatest(1, v_year - m.intro_year));
    v_cond := round((55 + random() * 40)::numeric, 1);
    v_hours := (v_age * (1500 + random() * 1500))::int;
    v_price := game.aircraft_value_cents(m, s, v_year - v_age, v_year, v_cond);
    insert into public.market_listings (world_id, model_id, built_year, flight_hours, flight_cycles, condition_pct,
      price_cents, lease_monthly_cents, delivery_game_hours, expires_at)
    values (p_world, m.id, v_year - v_age, v_hours,
      (v_hours * case when m.category in ('widebody') then 0.2 when m.category in ('narrowbody','freighter') then 0.6 else 1.1 end)::int,
      v_cond, v_price, round(v_price * s.lease_rate_monthly * 1.15), 12 + floor(random() * 36)::int,
      game.now() + game.real_interval(p_world, ((3 + random() * 7) * 1440)::numeric));
    v_open := v_open + 1; v_made := v_made + 1;
  end loop;
  return v_made;
end $$;

-- ------------------------------------------------------------------ world reconciliation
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

-- Called by pg_cron every minute (if enabled). Processes every active world.
create or replace function game.cron_tick() returns jsonb
language plpgsql as $$
declare w record; v_res jsonb := '{}'::jsonb;
begin
  for w in select id from public.worlds where status = 'active' loop
    v_res := v_res || jsonb_build_object(w.id::text, game.process_world(w.id, 'cron', 600));
  end loop;
  -- keep the processing log bounded (90 real days)
  delete from public.simulation_events where started_at < now() - interval '90 days';
  return v_res;
end $$;

insert into public.schema_migrations_app (version, note) values ('20261209000400', 'processor') on conflict do nothing;
