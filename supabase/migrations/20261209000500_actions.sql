-- =============================================================================
-- Public RPC API. Every function: SECURITY DEFINER, validates auth.uid(), checks
-- membership/permissions, reconciles the world first, runs in one transaction.
-- =============================================================================

create or replace function game.require_user() returns uuid
language plpgsql stable as $$
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  return auth.uid();
end $$;

create or replace function game.require_world_member(p_world uuid) returns void
language plpgsql stable as $$
begin
  perform game.require_user();
  if not exists (select 1 from public.world_members where world_id = p_world and user_id = auth.uid() and status = 'approved') then
    raise exception 'not_a_member_of_world' using errcode = '42501';
  end if;
end $$;

create or replace function game.require_perm(p_airline uuid, p_perm text) returns public.airlines
language plpgsql as $$
declare a public.airlines;
begin
  perform game.require_user();
  select * into a from public.airlines where id = p_airline;
  if not found then raise exception 'airline_not_found' using errcode = 'P0002'; end if;
  perform game.require_world_member(a.world_id);
  if not exists (select 1 from public.airline_members m where m.airline_id = p_airline and m.user_id = auth.uid()
                  and (p_perm = any(m.permissions) or 'admin' = any(m.permissions))) then
    raise exception 'not_authorized_for_airline' using errcode = '42501';
  end if;
  if (select status from public.worlds where id = a.world_id) <> 'active' then
    raise exception 'world_not_active' using errcode = 'P0001';
  end if;
  return a;
end $$;

-- Marks the airline as active. If it had been dormant (beyond the offline limit),
-- periodic schedules are shifted so the dormant gap is never charged or simulated.
create or replace function game.touch_airline(p_airline uuid) returns void
language plpgsql as $$
declare a public.airlines; v_limit int; v_gap interval; v_dormant_end timestamptz;
begin
  select * into a from public.airlines where id = p_airline for update;
  select offline_limit_hours into v_limit from public.world_settings where world_id = a.world_id;
  v_dormant_end := a.last_seen_at + make_interval(hours => v_limit);
  if v_dormant_end < game.now() then
    v_gap := game.now() - v_dormant_end;
    update public.loans set next_payment_at = next_payment_at + v_gap where airline_id = p_airline and status = 'active';
    update public.leases set next_payment_at = next_payment_at + v_gap where airline_id = p_airline and status = 'active';
    update public.airline_finances set next_overhead_at = next_overhead_at + v_gap where airline_id = p_airline;
    update public.aircraft set available_at = greatest(available_at, game.now())
     where airline_id = p_airline and status in ('idle', 'maintenance', 'delivery');
    perform game.notify(p_airline, 'system', 'Welcome back - operations resumed',
      'Your airline was paused after ' || v_limit || ' hours away. Automated routes and costs resume now.');
  end if;
  update public.airlines set last_seen_at = game.now(), dormant_since = null where id = p_airline;
end $$;

create or replace function game.find_action(p_airline uuid, p_request uuid) returns jsonb
language sql stable as $$ select result from public.action_log where airline_id = p_airline and request_id = p_request $$;

create or replace function game.save_action(p_airline uuid, p_request uuid, p_action text, p_result jsonb) returns jsonb
language plpgsql as $$
begin
  if p_request is not null then
    insert into public.action_log (airline_id, request_id, action, result) values (p_airline, p_request, p_action, p_result)
    on conflict do nothing;
  end if;
  return p_result;
end $$;

create or replace function game.random_code(p_len int) returns text
language sql volatile as $$
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '')
    from generate_series(1, p_len);
$$;

create or replace function game.new_registration(p_world uuid, p_country text) returns text
language plpgsql as $$
declare v_reg text; v_prefix text; v_try int := 0;
begin
  v_prefix := case p_country when 'US' then 'N' when 'CA' then 'C-' when 'GB' then 'G-' when 'DE' then 'D-'
    when 'FR' then 'F-' when 'ES' then 'EC-' when 'IT' then 'I-' when 'NL' then 'PH-' when 'AU' then 'VH-'
    when 'JP' then 'JA' when 'CN' then 'B-' when 'BR' then 'PR-' when 'MX' then 'XA-' when 'IN' then 'VT-'
    when 'IE' then 'EI-' when 'CH' then 'HB-' when 'NZ' then 'ZK-' when 'ZA' then 'ZS-' else coalesce(p_country, 'X') || '-' end;
  loop
    v_try := v_try + 1;
    v_reg := case when v_prefix = 'N' then 'N' || (100 + floor(random() * 900))::int || game.random_code(2)
                  when v_prefix = 'JA' then 'JA' || (10 + floor(random() * 89))::int || game.random_code(2)
                  else v_prefix || game.random_code(case when length(v_prefix) >= 3 then 3 else 4 end) end;
    exit when not exists (select 1 from public.aircraft where world_id = p_world and registration = v_reg) or v_try > 50;
  end loop;
  return v_reg;
end $$;

create or replace function game.add_aircraft(p_airline uuid, p_model text, p_ownership text, p_built_year int,
  p_condition numeric, p_hours numeric, p_cycles int, p_location bigint, p_available timestamptz, p_status text,
  p_acq_cents bigint)
returns public.aircraft language plpgsql as $$
declare a public.airlines; m public.aircraft_models; ac public.aircraft; v_country text;
begin
  select * into a from public.airlines where id = p_airline;
  select * into m from public.aircraft_models where id = p_model;
  select iso_country into v_country from public.airports where id = a.hq_airport_id;
  insert into public.aircraft (world_id, airline_id, model_id, registration, ownership, status, location_airport_id,
    available_at, seats, cargo_kg, built_year, condition_pct, total_hours, total_cycles, hours_since_check, livery)
  values (a.world_id, a.id, m.id, game.new_registration(a.world_id, v_country), p_ownership, p_status, p_location,
    p_available, m.seats, m.cargo_kg, p_built_year, p_condition, p_hours, p_cycles,
    least(p_hours, m.mx_interval_h * 0.3),
    jsonb_build_object('primary', a.color_primary, 'secondary', a.color_secondary))
  returning * into ac;
  insert into public.aircraft_financials (aircraft_id, airline_id, acquisition_cents) values (ac.id, a.id, p_acq_cents);
  insert into public.aircraft_history (world_id, aircraft_id, airline_id, event, details)
  values (a.world_id, ac.id, a.id, 'acquired', jsonb_build_object('model', m.id, 'ownership', p_ownership, 'price_cents', p_acq_cents));
  if m.category in ('regional_jet', 'narrowbody', 'widebody') or (m.category = 'freighter' and m.runway_class >= 3) then
    perform game.award(a.id, 'first_jet', 'First jet aircraft');
  end if;
  if m.category = 'widebody' or (m.category = 'freighter' and m.runway_class >= 4) then
    perform game.award(a.id, 'first_widebody', 'First widebody aircraft');
  end if;
  if (select count(*) from public.aircraft where airline_id = a.id and status not in ('sold', 'returned')) >= 100 then
    perform game.award(a.id, 'fleet_100', 'First 100-aircraft fleet');
  end if;
  return ac;
end $$;

-- =============================================================================
-- Worlds & membership
-- =============================================================================
create or replace function public.create_world(p_name text, p_settings jsonb default '{}')
returns uuid language plpgsql security definer set search_path = public, game as $$
declare v_uid uuid := game.require_user(); v_world uuid; v_code text;
begin
  if not exists (select 1 from public.profiles where id = v_uid) then
    insert into public.profiles (id) values (v_uid);
  end if;
  loop
    v_code := game.random_code(8);
    exit when not exists (select 1 from public.worlds where invite_code = v_code);
  end loop;
  insert into public.worlds (name, owner_id, invite_code, mode)
  values (trim(p_name), v_uid, v_code, coalesce(p_settings->>'mode', 'competitive'))
  returning id into v_world;
  insert into public.world_settings (world_id) values (v_world);
  update public.world_settings set
    sim_speed = coalesce((p_settings->>'sim_speed')::numeric, sim_speed),
    offline_limit_hours = coalesce((p_settings->>'offline_limit_hours')::int, offline_limit_hours),
    starting_cash_cents = coalesce((p_settings->>'starting_cash_cents')::bigint, starting_cash_cents),
    demand_multiplier = coalesce((p_settings->>'demand_multiplier')::numeric, demand_multiplier),
    consolidation_bonus = coalesce((p_settings->>'consolidation_bonus')::numeric, consolidation_bonus),
    price_scale = coalesce((p_settings->>'price_scale')::numeric, price_scale)
  where world_id = v_world;
  insert into public.world_members (world_id, user_id, role, status, decided_at) values (v_world, v_uid, 'owner', 'approved', now());
  perform game.refresh_market(v_world);
  perform game.activity(v_world, null, 'world', 'World "' || trim(p_name) || '" was created');
  return v_world;
end $$;

-- Returns the caller's worlds including pending requests (RLS hides pending worlds otherwise)
create or replace function public.my_worlds()
returns table (world_id uuid, name text, role text, status text, mode text, owner_name text, invite_code text, member_count bigint, has_airline boolean)
language sql stable security definer set search_path = public, game as $$
  select w.id, w.name, m.role, m.status, w.mode, p.display_name,
         case when w.owner_id = auth.uid() then w.invite_code end,
         (select count(*) from public.world_members x where x.world_id = w.id and x.status = 'approved'),
         exists (select 1 from public.airline_members am join public.airlines a on a.id = am.airline_id
                  where a.world_id = w.id and am.user_id = auth.uid())
    from public.world_members m join public.worlds w on w.id = m.world_id
    left join public.profiles p on p.id = w.owner_id
   where m.user_id = auth.uid() and m.status in ('approved', 'pending') and w.status <> 'archived'
   order by w.created_at;
$$;

create or replace function public.request_join_world(p_code text)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare v_uid uuid := game.require_user(); w public.worlds; v_status text;
begin
  if not exists (select 1 from public.profiles where id = v_uid) then insert into public.profiles (id) values (v_uid); end if;
  select * into w from public.worlds where invite_code = upper(trim(p_code)) and status = 'active';
  if not found then raise exception 'invalid_invite_code' using errcode = 'P0002'; end if;
  insert into public.world_members (world_id, user_id, role, status) values (w.id, v_uid, 'member', 'pending')
  on conflict (world_id, user_id) do update set status = case when world_members.status in ('rejected','removed') then 'pending' else world_members.status end,
    requested_at = case when world_members.status in ('rejected','removed') then now() else world_members.requested_at end
  returning status into v_status;
  return jsonb_build_object('world_id', w.id, 'world_name', w.name, 'status', v_status);
end $$;

create or replace function public.pending_requests(p_world uuid)
returns table (user_id uuid, display_name text, github_username text, avatar_url text, requested_at timestamptz)
language sql stable security definer set search_path = public, game as $$
  select m.user_id, p.display_name, p.github_username, p.avatar_url, m.requested_at
    from public.world_members m join public.profiles p on p.id = m.user_id join public.worlds w on w.id = m.world_id
   where m.world_id = p_world and m.status = 'pending' and w.owner_id = auth.uid();
$$;

create or replace function public.decide_membership(p_world uuid, p_user uuid, p_decision text)
returns void language plpgsql security definer set search_path = public, game as $$
begin
  perform game.require_user();
  if not exists (select 1 from public.worlds where id = p_world and owner_id = auth.uid()) then
    raise exception 'only_world_owner' using errcode = '42501';
  end if;
  if p_user = auth.uid() then raise exception 'cannot_change_own_membership'; end if;
  if p_decision not in ('approved', 'rejected', 'removed') then raise exception 'invalid_decision'; end if;
  update public.world_members set status = p_decision, decided_at = now() where world_id = p_world and user_id = p_user;
  if p_decision = 'approved' then
    perform game.activity(p_world, null, 'world', coalesce((select display_name from public.profiles where id = p_user), 'A pilot') || ' joined the world');
  end if;
end $$;

create or replace function public.regenerate_invite_code(p_world uuid)
returns text language plpgsql security definer set search_path = public, game as $$
declare v_code text;
begin
  perform game.require_user();
  if not exists (select 1 from public.worlds where id = p_world and owner_id = auth.uid()) then
    raise exception 'only_world_owner' using errcode = '42501';
  end if;
  loop v_code := game.random_code(8); exit when not exists (select 1 from public.worlds where invite_code = v_code); end loop;
  update public.worlds set invite_code = v_code where id = p_world;
  return v_code;
end $$;

-- Owner can change speed (re-anchors the clock so game time never jumps) and limits.
create or replace function public.update_world_settings(p_world uuid, p_settings jsonb)
returns void language plpgsql security definer set search_path = public, game as $$
declare v_now_game timestamptz;
begin
  perform game.require_user();
  if not exists (select 1 from public.worlds where id = p_world and owner_id = auth.uid()) then
    raise exception 'only_world_owner' using errcode = '42501';
  end if;
  perform game.process_world(p_world, 'settings', 400);
  if p_settings ? 'sim_speed' then
    v_now_game := game.game_time(p_world, game.now());
    update public.worlds set real_epoch = game.now(), game_epoch = v_now_game where id = p_world;
    -- keep job slots monotonic after re-anchoring
    update public.market_demand set last_slot = -1 where world_id = p_world;
  end if;
  update public.world_settings set
    sim_speed = coalesce((p_settings->>'sim_speed')::numeric, sim_speed),
    offline_limit_hours = coalesce((p_settings->>'offline_limit_hours')::int, offline_limit_hours),
    demand_multiplier = coalesce((p_settings->>'demand_multiplier')::numeric, demand_multiplier),
    consolidation_bonus = coalesce((p_settings->>'consolidation_bonus')::numeric, consolidation_bonus),
    updated_at = now()
  where world_id = p_world;
  if p_settings ? 'status' and p_settings->>'status' in ('active', 'paused') then
    update public.worlds set status = p_settings->>'status' where id = p_world;
  end if;
end $$;

-- =============================================================================
-- Airline creation
-- =============================================================================
create or replace function public.create_airline(
  p_world uuid, p_name text, p_code text, p_color_primary text, p_color_secondary text,
  p_emblem jsonb, p_hq_airport bigint, p_region text, p_starter text, p_business_model text default 'regional')
returns uuid language plpgsql security definer set search_path = public, game as $$
declare
  v_uid uuid := game.require_user(); s public.world_settings; hq public.airports; v_airline uuid; v_model text; v_n int;
  v_year int; i int; n record;
begin
  perform game.require_world_member(p_world);
  if exists (select 1 from public.airline_members am join public.airlines a on a.id = am.airline_id
              where a.world_id = p_world and am.user_id = v_uid) then
    raise exception 'already_has_airline_in_world' using errcode = 'P0001';
  end if;
  select * into hq from public.airports where id = p_hq_airport;
  if not found or not hq.network or hq.tier > 4 or hq.max_runway_class < 1 then
    raise exception 'invalid_headquarters: choose a scheduled-service airport of tier 1-4' using errcode = 'P0001';
  end if;
  select * into s from public.world_settings where world_id = p_world;
  v_model := case p_starter when 'king_air' then 'be200' when 'twin_otter' then 'dhc6' else 'c208b' end;
  v_n := case p_starter when 'twin_otter' then 1 else 2 end;
  v_year := game.world_year(p_world);

  begin
    insert into public.airlines (world_id, owner_id, name, code, color_primary, color_secondary, emblem, hq_airport_id,
      start_region, business_model, last_seen_at)
    values (p_world, v_uid, trim(p_name), upper(trim(p_code)), p_color_primary, p_color_secondary,
      coalesce(p_emblem, '{"shape":"circle","glyph":"wing"}'), p_hq_airport, p_region,
      coalesce(p_business_model, 'regional'), game.now())
    returning id into v_airline;
  exception when unique_violation then
    raise exception 'airline_name_or_code_taken' using errcode = 'P0001';
  end;
  insert into public.airline_members (airline_id, user_id) values (v_airline, v_uid);
  insert into public.airline_finances (airline_id, world_id, cash_cents, next_overhead_at)
  values (v_airline, p_world, 0, game.now() + game.real_interval(p_world, 1440));
  perform game.post_ledger(v_airline, s.starting_cash_cents, 'starting_capital', 'equity', 'start:' || v_airline,
    'airline', v_airline::text, 'Founding capital');

  -- home airport + up to four nearby compatible airports
  insert into public.airport_access (world_id, airline_id, airport_id, kind) values (p_world, v_airline, hq.id, 'headquarters');
  for n in select a.id from public.airports a
            where a.network and a.id <> hq.id and a.tier <= 3 and a.max_runway_class >= 1
              and a.lat between hq.lat - 6 and hq.lat + 6
              and game.distance_km(hq.lat, hq.lon, a.lat, a.lon) between 40 and 600
            order by game.distance_km(hq.lat, hq.lon, a.lat, a.lon) limit 4 loop
    insert into public.airport_access (world_id, airline_id, airport_id, kind) values (p_world, v_airline, n.id, 'station');
  end loop;

  for i in 1..v_n loop
    perform game.add_aircraft(v_airline, v_model, 'owned', v_year - 12, 82, 9000, 8000, hq.id, game.now(), 'idle', 0);
  end loop;
  if p_starter = 'twin_otter' then
    perform game.add_aircraft(v_airline, 'c172', 'owned', v_year - 15, 85, 4000, 4000, hq.id, game.now(), 'idle', 0);
  end if;

  perform game.activity(p_world, v_airline, 'founding', trim(p_name) || ' (' || upper(trim(p_code)) || ') was founded at ' || coalesce(hq.iata, hq.ident),
    jsonb_build_object('hq', hq.id));
  return v_airline;
end $$;

-- Cooperative mode: add another world member to an airline with chosen permissions
create or replace function public.add_airline_member(p_airline uuid, p_user uuid, p_permissions text[])
returns void language plpgsql security definer set search_path = public, game as $$
declare a public.airlines;
begin
  a := game.require_perm(p_airline, 'admin');
  if (select mode from public.worlds where id = a.world_id) <> 'cooperative' then
    raise exception 'cooperative_mode_required: this world was created in competitive mode';
  end if;
  if not exists (select 1 from public.world_members where world_id = a.world_id and user_id = p_user and status = 'approved') then
    raise exception 'user_not_in_world';
  end if;
  if exists (select 1 from public.airline_members am join public.airlines x on x.id = am.airline_id
              where x.world_id = a.world_id and am.user_id = p_user and x.id <> p_airline) then
    raise exception 'user_already_operates_an_airline_here';
  end if;
  if not (p_permissions <@ array['dispatch','fleet','routes','finance','admin']) then raise exception 'invalid_permissions'; end if;
  insert into public.airline_members (airline_id, user_id, permissions) values (p_airline, p_user, p_permissions)
  on conflict (airline_id, user_id) do update set permissions = excluded.permissions;
end $$;

-- =============================================================================
-- Sync & reads
-- =============================================================================
create or replace function public.sync_world(p_world uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare v_res jsonb; v_airline uuid; s public.world_settings; w public.worlds;
begin
  perform game.require_world_member(p_world);
  v_res := game.process_world(p_world, 'sync', 400);
  select a.id into v_airline from public.airlines a join public.airline_members m on m.airline_id = a.id
   where a.world_id = p_world and m.user_id = auth.uid() limit 1;
  if v_airline is not null then perform game.touch_airline(v_airline); end if;
  select * into s from public.world_settings where world_id = p_world;
  select * into w from public.worlds where id = p_world;
  return jsonb_build_object('server_now', game.now(), 'game_now', game.game_time(p_world, game.now()),
    'real_epoch', w.real_epoch, 'game_epoch', w.game_epoch, 'sim_speed', s.sim_speed,
    'offline_limit_hours', s.offline_limit_hours, 'airline_id', v_airline, 'processing', v_res);
end $$;

create or replace function public.get_airport_jobs(p_world uuid, p_airport bigint)
returns setof public.jobs language plpgsql security definer set search_path = public, game as $$
declare v_airline uuid;
begin
  perform game.require_world_member(p_world);
  perform game.generate_jobs(p_world, p_airport);
  select a.id into v_airline from public.airlines a join public.airline_members m on m.airline_id = a.id
   where a.world_id = p_world and m.user_id = auth.uid() limit 1;
  return query
    select * from public.jobs j
     where j.world_id = p_world and j.current_airport_id = p_airport
       and ((j.status = 'available' and j.expires_at > game.now()) or (j.status = 'held' and j.holder_airline_id = v_airline))
     order by j.status desc, j.payout_cents desc;
end $$;

create or replace function public.search_airports(p_query text, p_limit int default 20)
returns setof public.airports language sql stable security definer set search_path = public, game as $$
  select * from public.airports a
   where a.max_runway_class > 0 and (
         upper(a.iata) = upper(trim(p_query)) or upper(a.icao) = upper(trim(p_query)) or upper(a.ident) = upper(trim(p_query))
      or a.name ilike '%' || trim(p_query) || '%' or a.served_city ilike '%' || trim(p_query) || '%'
      or a.municipality ilike '%' || trim(p_query) || '%' or upper(a.iso_country) = upper(trim(p_query)))
   order by (upper(a.iata) = upper(trim(p_query))) desc nulls last, a.tier desc, a.network desc, a.name
   limit least(greatest(p_limit, 1), 100);
$$;

-- =============================================================================
-- Airport access
-- =============================================================================
create or replace function public.airport_access_quote(p_airline uuid, p_airport bigint)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; ap public.airports; s public.world_settings; v_fee bigint; v_near numeric; v_reach numeric;
begin
  perform game.require_user();
  select * into a from public.airlines where id = p_airline;
  if not game.is_airline_member(p_airline) then raise exception 'not_authorized_for_airline' using errcode = '42501'; end if;
  select * into ap from public.airports where id = p_airport;
  select * into s from public.world_settings where world_id = a.world_id;
  v_fee := round(game.tier_const('access_fee_cents', ap.tier) * s.airport_access_multiplier);
  select min(game.distance_km(ap.lat, ap.lon, x.lat, x.lon)) into v_near
    from public.airport_access aa join public.airports x on x.id = aa.airport_id where aa.airline_id = p_airline;
  select greatest(1500, coalesce(max(m.range_km), 0)) into v_reach
    from public.aircraft ac join public.aircraft_models m on m.id = ac.model_id
   where ac.airline_id = p_airline and ac.status not in ('sold', 'returned');
  return jsonb_build_object(
    'airport_id', ap.id, 'tier', ap.tier, 'fee_cents', v_fee,
    'required_level', game.tier_const('access_level', ap.tier), 'level', a.level,
    'required_reputation', game.tier_const('access_reputation', ap.tier), 'reputation', a.reputation,
    'nearest_station_km', round(coalesce(v_near, 0)), 'network_reach_km', v_reach,
    'compatible', ap.max_runway_class > 0,
    'already_unlocked', exists (select 1 from public.airport_access where airline_id = p_airline and airport_id = p_airport),
    'eligible', ap.max_runway_class > 0 and a.level >= game.tier_const('access_level', ap.tier)
                and a.reputation >= game.tier_const('access_reputation', ap.tier) and coalesce(v_near, 0) <= v_reach);
end $$;

create or replace function public.unlock_airport(p_airline uuid, p_airport bigint, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; q jsonb; v_prev jsonb; ap public.airports;
begin
  a := game.require_perm(p_airline, 'routes');
  v_prev := game.find_action(p_airline, p_request); if v_prev is not null then return v_prev; end if;
  perform game.process_world(a.world_id, 'unlock', 200);
  perform game.touch_airline(p_airline);
  q := public.airport_access_quote(p_airline, p_airport);
  if (q->>'already_unlocked')::boolean then raise exception 'already_unlocked'; end if;
  if not (q->>'compatible')::boolean then raise exception 'airport_not_operable (seaplane base or unsupported facility)'; end if;
  if a.level < (q->>'required_level')::int then raise exception 'company_level_too_low: requires level %', q->>'required_level'; end if;
  if a.reputation < (q->>'required_reputation')::numeric then raise exception 'reputation_too_low: requires %', q->>'required_reputation'; end if;
  if (q->>'nearest_station_km')::numeric > (q->>'network_reach_km')::numeric then
    raise exception 'outside_network_reach: nearest station % km, reach % km', q->>'nearest_station_km', q->>'network_reach_km';
  end if;
  perform game.post_ledger(p_airline, -(q->>'fee_cents')::bigint, 'airport_access', 'opex', 'access:' || p_airline || ':' || p_airport,
    'airport', p_airport::text, 'Station opening fee', null, false);
  insert into public.airport_access (world_id, airline_id, airport_id, kind, fee_paid_cents)
  values (a.world_id, p_airline, p_airport, 'station', (q->>'fee_cents')::bigint);
  select * into ap from public.airports where id = p_airport;
  if ap.tier >= 5 then
    perform game.activity(a.world_id, p_airline, 'expansion', a.name || ' opened a station at ' || coalesce(ap.iata, ap.ident) || ' (' || ap.name || ')');
  end if;
  return game.save_action(p_airline, p_request, 'unlock_airport', jsonb_build_object('airport_id', p_airport, 'fee_cents', q->'fee_cents'));
end $$;

-- =============================================================================
-- Marketplace: buy / lease / sell / return
-- =============================================================================
create or replace function public.acquire_aircraft(
  p_airline uuid, p_listing uuid, p_model text, p_mode text, p_delivery_airport bigint, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare
  a public.airlines; l public.market_listings; m public.aircraft_models; s public.world_settings; ap public.airports;
  v_prev jsonb; v_price bigint; v_lease bigint; v_built int; v_cond numeric; v_hours numeric; v_cycles int;
  v_delivery_h numeric; ac public.aircraft; v_year int; v_cash bigint; v_debt bigint;
begin
  a := game.require_perm(p_airline, 'fleet');
  v_prev := game.find_action(p_airline, p_request); if v_prev is not null then return v_prev; end if;
  if p_mode not in ('buy', 'lease') then raise exception 'invalid_mode'; end if;
  perform game.process_world(a.world_id, 'acquire', 200);
  perform game.touch_airline(p_airline);
  select * into s from public.world_settings where world_id = a.world_id;
  v_year := game.world_year(a.world_id);
  select * into a from public.airlines where id = p_airline;

  if p_listing is not null then
    select * into l from public.market_listings where id = p_listing and world_id = a.world_id for update;
    if not found or l.sold_to_airline_id is not null or l.expires_at < game.now() then
      raise exception 'listing_unavailable: another airline bought it or it expired' using errcode = 'P0001';
    end if;
    select * into m from public.aircraft_models where id = l.model_id;
    v_price := l.price_cents; v_lease := l.lease_monthly_cents; v_built := l.built_year; v_cond := l.condition_pct;
    v_hours := l.flight_hours; v_cycles := l.flight_cycles; v_delivery_h := l.delivery_game_hours;
  else
    select * into m from public.aircraft_models where id = p_model;
    if not found then raise exception 'unknown_model'; end if;
    if m.production_status <> 'in_production' then raise exception 'not_in_production: look for used listings'; end if;
    v_price := game.aircraft_value_cents(m, s, v_year, v_year, 100);
    v_lease := round(v_price * s.lease_rate_monthly);
    v_built := v_year; v_cond := 100; v_hours := 0; v_cycles := 0; v_delivery_h := 96;
  end if;

  if a.level < m.unlock_level then raise exception 'company_level_too_low: % requires level %', m.model, m.unlock_level; end if;
  select * into ap from public.airports where id = p_delivery_airport;
  if not exists (select 1 from public.airport_access where airline_id = p_airline and airport_id = p_delivery_airport) then
    raise exception 'delivery_airport_not_in_network';
  end if;
  if m.runway_class > ap.max_runway_class then raise exception 'delivery_airport_incompatible with %', m.model; end if;

  select cash_cents, debt_cents into v_cash, v_debt from public.airline_finances where airline_id = p_airline;
  if p_mode = 'buy' then
    perform game.post_ledger(p_airline, -v_price, 'aircraft_purchase', 'capex', 'acquire:' || coalesce(p_request::text, gen_random_uuid()::text),
      'aircraft_model', m.id, m.model, null, false);
  else
    -- operating lease: first month as deposit; leases count against credit (2 months each)
    if v_cash < v_lease * 2 then raise exception 'insufficient_funds: lease requires two months of payments in cash'; end if;
    perform game.post_ledger(p_airline, -v_lease, 'aircraft_lease', 'opex', 'lease-first:' || coalesce(p_request::text, gen_random_uuid()::text),
      'aircraft_model', m.id, m.model || ' (first lease payment)', null, false);
  end if;

  ac := game.add_aircraft(p_airline, m.id, case when p_mode = 'buy' then 'owned' else 'leased' end, v_built, v_cond,
          v_hours, v_cycles, p_delivery_airport, game.now() + game.real_interval(a.world_id, v_delivery_h * 60), 'delivery',
          case when p_mode = 'buy' then v_price else 0 end);
  if p_mode = 'lease' then
    insert into public.leases (world_id, airline_id, aircraft_id, monthly_cents, next_payment_at, payments_made)
    values (a.world_id, p_airline, ac.id, v_lease, game.now() + game.real_interval(a.world_id, 30 * 1440), 1);
  end if;
  if p_listing is not null then
    update public.market_listings set sold_to_airline_id = p_airline, sold_at = now() where id = p_listing;
  end if;
  if m.category = 'widebody' or v_price >= 2000000000 then
    perform game.activity(a.world_id, p_airline, 'purchase', a.name || ' acquired a ' || m.manufacturer || ' ' || m.model);
  end if;
  return game.save_action(p_airline, p_request, 'acquire_aircraft', jsonb_build_object(
    'aircraft_id', ac.id, 'registration', ac.registration, 'mode', p_mode, 'price_cents', v_price,
    'lease_monthly_cents', v_lease, 'delivered_at', ac.available_at));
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

create or replace function public.update_aircraft(p_airline uuid, p_aircraft uuid, p_nickname text, p_registration text, p_livery jsonb)
returns void language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; v_reg text;
begin
  a := game.require_perm(p_airline, 'fleet');
  if not exists (select 1 from public.aircraft where id = p_aircraft and airline_id = p_airline) then raise exception 'aircraft_not_found'; end if;
  v_reg := upper(trim(p_registration));
  if v_reg is not null and v_reg !~ '^[A-Z0-9][A-Z0-9-]{2,9}$' then raise exception 'invalid_registration'; end if;
  begin
    update public.aircraft set
      nickname = coalesce(left(trim(p_nickname), 40), nickname),
      registration = coalesce(v_reg, registration),
      livery = coalesce(p_livery, livery)
    where id = p_aircraft;
  exception when unique_violation then raise exception 'registration_taken';
  end;
end $$;

-- =============================================================================
-- Flight operations
-- =============================================================================
create or replace function public.dispatch_flight(p_airline uuid, p_aircraft uuid, p_dest bigint, p_job_ids bigint[], p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare
  a public.airlines; ac public.aircraft; m public.aircraft_models; d public.airports; s public.world_settings;
  v_prev jsonb; v_pax int := 0; v_cargo int := 0; v_n int; v_rev bigint := 0; v_cons boolean; f public.flights;
  v_jobs bigint[] := coalesce(p_job_ids, '{}');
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
  if ac.hours_since_check >= m.mx_interval_h * 1.2 then raise exception 'aircraft_grounded: maintenance overdue'; end if;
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
    if v_cargo > ac.cargo_kg then raise exception 'cargo_capacity_exceeded: % / % kg', v_cargo, ac.cargo_kg; end if;
    select coalesce(sum(payout_cents), 0) into v_rev from public.jobs where id = any(v_jobs) and dest_id = p_dest;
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
    insert into public.flight_manifest (flight_id, job_id, world_id, kind, quantity, weight_kg, final_dest_id)
    select f.id, id, world_id, kind, quantity, weight_kg, dest_id from public.jobs where id = any(v_jobs);
  end if;
  return game.save_action(p_airline, p_request, 'dispatch_flight', jsonb_build_object(
    'flight_id', f.id, 'depart_at', f.depart_at, 'arrive_at', f.arrive_at, 'expected_revenue_cents', v_rev,
    'consolidated', v_cons, 'pax', v_pax, 'cargo_kg', v_cargo));
end $$;

create or replace function public.quote_flight(p_airline uuid, p_aircraft uuid, p_dest bigint, p_pax int, p_cargo int)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare ac public.aircraft; m public.aircraft_models; s public.world_settings; o public.airports; d public.airports; v_km numeric; q jsonb;
begin
  perform game.require_user();
  if not game.is_airline_member(p_airline) then raise exception 'not_authorized_for_airline' using errcode = '42501'; end if;
  select * into ac from public.aircraft where id = p_aircraft and airline_id = p_airline;
  select * into m from public.aircraft_models where id = ac.model_id;
  select * into s from public.world_settings where world_id = ac.world_id;
  select * into o from public.airports where id = ac.location_airport_id;
  select * into d from public.airports where id = p_dest;
  v_km := game.distance_km(o.lat, o.lon, d.lat, d.lon);
  q := game.flight_quote(m, s, v_km, p_pax, p_cargo, ac.seats, ac.cargo_kg, o.tier, d.tier, ac.condition_pct,
        case when p_pax = 0 and p_cargo = 0 then 'reposition' else 'manual' end);
  return q || jsonb_build_object('distance_km', round(v_km, 1), 'in_range', v_km <= (q->>'max_range_km')::numeric,
    'runway_ok', m.runway_class <= d.max_runway_class,
    'real_seconds', round((q->>'block_min')::numeric * 60 / s.sim_speed));
end $$;

create or replace function public.start_maintenance(p_airline uuid, p_aircraft uuid, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; ac public.aircraft; v_prev jsonb; v_cost bigint;
begin
  a := game.require_perm(p_airline, 'fleet');
  v_prev := game.find_action(p_airline, p_request); if v_prev is not null then return v_prev; end if;
  perform game.process_world(a.world_id, 'maintenance', 200);
  select * into ac from public.aircraft where id = p_aircraft and airline_id = p_airline for update;
  if not found then raise exception 'aircraft_not_found'; end if;
  if ac.status <> 'idle' then raise exception 'aircraft_not_available: status is %', ac.status; end if;
  v_cost := game.begin_maintenance(ac.id, greatest(game.now(), ac.available_at), false);
  return game.save_action(p_airline, p_request, 'start_maintenance', jsonb_build_object('aircraft_id', ac.id, 'cost_cents', v_cost));
end $$;

-- =============================================================================
-- Scheduled routes
-- =============================================================================
create or replace function public.create_route(p_airline uuid, p_origin bigint, p_dest bigint, p_aircraft uuid,
  p_fare_cents int, p_min_load_factor numeric, p_cargo boolean, p_min_interval_game_min int, p_auto_mx boolean, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; ac public.aircraft; m public.aircraft_models; o public.airports; d public.airports;
        s public.world_settings; v_prev jsonb; v_km numeric; v_route uuid;
begin
  a := game.require_perm(p_airline, 'routes');
  v_prev := game.find_action(p_airline, p_request); if v_prev is not null then return v_prev; end if;
  perform game.process_world(a.world_id, 'route', 200);
  perform game.touch_airline(p_airline);
  select * into s from public.world_settings where world_id = a.world_id;
  if a.level < s.route_unlock_level then
    raise exception 'scheduled_routes_locked: reach company level % to automate routes', s.route_unlock_level;
  end if;
  if not exists (select 1 from public.airport_access where airline_id = p_airline and airport_id = p_origin)
     or not exists (select 1 from public.airport_access where airline_id = p_airline and airport_id = p_dest) then
    raise exception 'both_airports_must_be_in_network';
  end if;
  select * into ac from public.aircraft where id = p_aircraft and airline_id = p_airline for update;
  if not found then raise exception 'aircraft_not_found'; end if;
  if ac.route_id is not null then raise exception 'aircraft_already_on_a_route'; end if;
  if ac.status in ('sold', 'returned') then raise exception 'aircraft_not_in_fleet'; end if;
  select * into m from public.aircraft_models where id = ac.model_id;
  select * into o from public.airports where id = p_origin;
  select * into d from public.airports where id = p_dest;
  if m.runway_class > o.max_runway_class or m.runway_class > d.max_runway_class then raise exception 'airport_incompatible_with_aircraft'; end if;
  v_km := game.distance_km(o.lat, o.lon, d.lat, d.lon);
  if v_km > m.range_km then raise exception 'out_of_range: % km exceeds % km at full payload', round(v_km), m.range_km; end if;
  if p_fare_cents is null or p_fare_cents <= 0 then p_fare_cents := game.fare_cents(s, v_km, 'economy'); end if;
  insert into public.routes (world_id, airline_id, origin_id, dest_id, aircraft_id, fare_cents, cargo_enabled,
    min_load_factor, min_departure_interval_game_min, auto_maintenance)
  values (a.world_id, p_airline, p_origin, p_dest, p_aircraft, p_fare_cents, coalesce(p_cargo, true),
    least(0.95, greatest(0, coalesce(p_min_load_factor, 0.25))), p_min_interval_game_min, coalesce(p_auto_mx, true))
  returning id into v_route;
  update public.aircraft set route_id = v_route where id = p_aircraft;
  perform game.activity(a.world_id, p_airline, 'route', a.name || ' launched ' || coalesce(o.iata, o.ident) || ' - ' || coalesce(d.iata, d.ident));
  return game.save_action(p_airline, p_request, 'create_route', jsonb_build_object('route_id', v_route));
end $$;

create or replace function public.update_route(p_airline uuid, p_route uuid, p_status text, p_fare_cents int,
  p_min_load_factor numeric, p_cargo boolean, p_min_interval_game_min int)
returns void language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; r public.routes;
begin
  a := game.require_perm(p_airline, 'routes');
  perform game.process_world(a.world_id, 'route', 200);
  perform game.touch_airline(p_airline);
  select * into r from public.routes where id = p_route and airline_id = p_airline for update;
  if not found then raise exception 'route_not_found'; end if;
  if p_status is not null and p_status not in ('active', 'suspended', 'deleted') then raise exception 'invalid_status'; end if;
  update public.routes set
    status = coalesce(p_status, status),
    suspended_reason = case when p_status = 'active' then null when p_status = 'suspended' then 'Suspended by airline' else suspended_reason end,
    consecutive_cancellations = case when p_status = 'active' then 0 else consecutive_cancellations end,
    fare_cents = coalesce(p_fare_cents, fare_cents),
    min_load_factor = coalesce(least(0.95, greatest(0, p_min_load_factor)), min_load_factor),
    cargo_enabled = coalesce(p_cargo, cargo_enabled),
    min_departure_interval_game_min = case when p_min_interval_game_min = 0 then null else coalesce(p_min_interval_game_min, min_departure_interval_game_min) end
  where id = p_route;
  if p_status = 'deleted' then
    update public.aircraft set route_id = null where id = r.aircraft_id;
    update public.routes set aircraft_id = null where id = p_route;
  end if;
end $$;

-- Route planning: demand, competition and per-aircraft profitability forecast.
create or replace function public.route_analysis(p_airline uuid, p_origin bigint, p_dest bigint)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; s public.world_settings; o public.airports; d public.airports; v_km numeric; v_D numeric;
        v_fare bigint; v_models jsonb := '[]'::jsonb; m public.aircraft_models; q jsonb; v_deps numeric; v_pax numeric;
        v_rev numeric; v_cost numeric; v_comp int; v_be numeric; v_rep numeric;
begin
  perform game.require_user();
  select * into a from public.airlines where id = p_airline;
  if not game.is_airline_member(p_airline) then raise exception 'not_authorized_for_airline' using errcode = '42501'; end if;
  select * into s from public.world_settings where world_id = a.world_id;
  select * into o from public.airports where id = p_origin;
  select * into d from public.airports where id = p_dest;
  v_km := game.distance_km(o.lat, o.lon, d.lat, d.lon);
  v_D := game.od_daily_demand(s, o.tier, d.tier, v_km, game.game_time(a.world_id, game.now()));
  v_fare := game.fare_cents(s, v_km, 'economy');
  v_rep := 0.7 + 0.6 * a.reputation / 100;
  select count(*) into v_comp from public.routes r
   where r.world_id = a.world_id and r.status = 'active'
     and ((r.origin_id = p_origin and r.dest_id = p_dest) or (r.origin_id = p_dest and r.dest_id = p_origin));
  for m in select * from public.aircraft_models
            where range_km >= v_km and runway_class <= least(o.max_runway_class, d.max_runway_class)
            order by (seats + cargo_kg / 100) loop
    v_deps := 1440.0 / (2 * (v_km / m.cruise_kmh * 60 + game.climb_descent_min(m.category) + game.taxi_min(m.category) + m.turnaround_min));
    if m.seats > 0 then
      v_pax := least(m.seats, v_D * v_rep / (v_comp + 1) / v_deps);
      q := game.flight_quote(m, s, v_km, round(v_pax)::int, 0, m.seats, m.cargo_kg, o.tier, d.tier, 85, 'scheduled');
      v_rev := v_pax * v_fare + game.cargo_cents(s, v_km, least(m.cargo_kg, v_D * 20 / (v_comp + 1) / v_deps), 'standard');
      v_be := (q->>'total_cents')::numeric / greatest(m.seats * v_fare, 1);
    else
      v_pax := least(m.cargo_kg, v_D * 120 / (v_comp + 1) / v_deps);
      q := game.flight_quote(m, s, v_km, 0, round(v_pax)::int, 0, m.cargo_kg, o.tier, d.tier, 85, 'scheduled');
      v_rev := game.cargo_cents(s, v_km, v_pax, 'standard');
      v_be := (q->>'total_cents')::numeric / greatest(game.cargo_cents(s, v_km, m.cargo_kg, 'standard'), 1);
    end if;
    v_cost := (q->>'total_cents')::numeric;
    v_models := v_models || jsonb_build_object('model_id', m.id, 'model', m.manufacturer || ' ' || m.model,
      'unlock_level', m.unlock_level, 'expected_load', round(v_pax),
      'load_factor', round(v_pax / greatest(case when m.seats > 0 then m.seats else m.cargo_kg end, 1), 3),
      'revenue_cents', round(v_rev), 'cost_cents', round(v_cost), 'profit_cents', round(v_rev - v_cost),
      'breakeven_load_factor', round(v_be, 3), 'departures_per_day', round(v_deps, 2),
      'daily_profit_cents', round((v_rev - v_cost) * v_deps * 2), 'cost_breakdown', q,
      'owned', exists (select 1 from public.aircraft x where x.airline_id = p_airline and x.model_id = m.id and x.status not in ('sold','returned')));
  end loop;
  return jsonb_build_object('distance_km', round(v_km, 1), 'daily_demand_each_way', round(v_D, 1),
    'suggested_fare_cents', v_fare, 'competing_routes', v_comp,
    'origin', jsonb_build_object('id', o.id, 'tier', o.tier, 'class', o.max_runway_class),
    'dest', jsonb_build_object('id', d.id, 'tier', d.tier, 'class', d.max_runway_class),
    'aircraft', v_models,
    'note', 'Forecast from the simulated gravity demand model; assumes an even split with current competitors.');
end $$;

-- =============================================================================
-- Finance: loans
-- =============================================================================
create or replace function public.loan_offer(p_airline uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; s public.world_settings; v_fleet bigint; v_profit bigint; v_debt bigint; v_cap bigint; v_rate numeric;
begin
  perform game.require_user();
  if not game.is_airline_member(p_airline) then raise exception 'not_authorized_for_airline' using errcode = '42501'; end if;
  select * into a from public.airlines where id = p_airline;
  select * into s from public.world_settings where world_id = a.world_id;
  select coalesce(sum(game.aircraft_value_cents(m, s, ac.built_year, game.world_year(a.world_id), ac.condition_pct)), 0)
    into v_fleet from public.aircraft ac join public.aircraft_models m on m.id = ac.model_id
   where ac.airline_id = p_airline and ac.ownership = 'owned' and ac.status not in ('sold', 'returned');
  select coalesce(sum(revenue_cents - opex_cents), 0) into v_profit from public.daily_stats
   where airline_id = p_airline and game_day >= (game.game_time(a.world_id, game.now()) at time zone 'UTC')::date - 30;
  select debt_cents into v_debt from public.airline_finances where airline_id = p_airline;
  v_cap := greatest(0, round(v_fleet * 0.6) + greatest(v_profit, 0) * 3 + 50000000 - v_debt);
  v_rate := s.loan_base_rate + (100 - a.reputation) / 100 * 0.04 + case when v_debt > v_fleet * 0.5 then 0.03 else 0 end;
  return jsonb_build_object('capacity_cents', v_cap, 'annual_rate', round(v_rate, 4), 'fleet_value_cents', v_fleet,
    'profit_30d_cents', v_profit, 'debt_cents', v_debt, 'terms_months', jsonb_build_array(6, 12, 24, 48),
    'note', 'Months are game months (30 game days). Capacity = 60% of owned fleet value + 3x last-30-day operating profit + $500k - existing debt.');
end $$;

create or replace function public.take_loan(p_airline uuid, p_amount_cents bigint, p_term_months int, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; v_prev jsonb; o jsonb; v_rate numeric; v_pay bigint; v_id uuid; r numeric;
begin
  a := game.require_perm(p_airline, 'finance');
  v_prev := game.find_action(p_airline, p_request); if v_prev is not null then return v_prev; end if;
  perform game.process_world(a.world_id, 'loan', 200);
  perform game.touch_airline(p_airline);
  if p_term_months not in (6, 12, 24, 48) then raise exception 'invalid_term'; end if;
  o := public.loan_offer(p_airline);
  if p_amount_cents <= 0 or p_amount_cents > (o->>'capacity_cents')::bigint then
    raise exception 'exceeds_borrowing_capacity: max %', (o->>'capacity_cents')::bigint / 100;
  end if;
  v_rate := (o->>'annual_rate')::numeric; r := v_rate / 12;
  v_pay := ceil(p_amount_cents * r / (1 - power(1 + r, -p_term_months)));
  insert into public.loans (world_id, airline_id, principal_cents, annual_rate, term_payments, payment_cents, remaining_cents, next_payment_at)
  values (a.world_id, p_airline, p_amount_cents, v_rate, p_term_months, v_pay, p_amount_cents,
          game.now() + game.real_interval(a.world_id, 30 * 1440))
  returning id into v_id;
  perform game.post_ledger(p_airline, p_amount_cents, 'loan_drawdown', 'financing', 'loan:' || v_id || ':draw', 'loan', v_id::text);
  update public.airline_finances set debt_cents = debt_cents + p_amount_cents where airline_id = p_airline;
  return game.save_action(p_airline, p_request, 'take_loan', jsonb_build_object('loan_id', v_id, 'payment_cents', v_pay, 'annual_rate', v_rate));
end $$;

create or replace function public.repay_loan(p_airline uuid, p_loan uuid, p_amount_cents bigint, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare a public.airlines; l public.loans; v_prev jsonb; v_amt bigint;
begin
  a := game.require_perm(p_airline, 'finance');
  v_prev := game.find_action(p_airline, p_request); if v_prev is not null then return v_prev; end if;
  select * into l from public.loans where id = p_loan and airline_id = p_airline and status = 'active' for update;
  if not found then raise exception 'loan_not_found'; end if;
  v_amt := least(l.remaining_cents, greatest(p_amount_cents, 0));
  perform game.post_ledger(p_airline, -v_amt, 'loan_principal', 'financing', 'loan:' || l.id || ':prepay:' || p_request, 'loan', l.id::text, 'Early repayment', null, false);
  update public.loans set remaining_cents = remaining_cents - v_amt,
         status = case when remaining_cents - v_amt <= 0 then 'repaid' else 'active' end,
         payment_cents = case when remaining_cents - v_amt <= 0 then payment_cents
                              else least(payment_cents, remaining_cents - v_amt) end
   where id = l.id;
  update public.airline_finances set debt_cents = greatest(0, debt_cents - v_amt) where airline_id = p_airline;
  return game.save_action(p_airline, p_request, 'repay_loan', jsonb_build_object('repaid_cents', v_amt));
end $$;

-- =============================================================================
-- Public multiplayer stats, messaging, notifications, backups
-- =============================================================================
create or replace function public.world_rankings(p_world uuid)
returns table (airline_id uuid, name text, code text, color_primary text, owner_name text, level int, reputation numeric,
               fleet_size bigint, passengers bigint, cargo_kg bigint, flights bigint, stations bigint, routes bigint,
               valuation_cents bigint)
language plpgsql stable security definer set search_path = public, game as $$
declare s public.world_settings;
begin
  perform game.require_world_member(p_world);
  select * into s from public.world_settings where world_id = p_world;
  return query
  select a.id, a.name, a.code, a.color_primary, p.display_name, a.level, a.reputation,
    (select count(*) from public.aircraft x where x.airline_id = a.id and x.status not in ('sold','returned')),
    f.passengers_carried, f.cargo_kg_carried, f.flights_completed,
    (select count(*) from public.airport_access x where x.airline_id = a.id),
    (select count(*) from public.routes x where x.airline_id = a.id and x.status = 'active'),
    -- valuation = equity (cash + owned fleet - debt) + 3 years of trailing-30-day profit, floored at equity
    (f.cash_cents - f.debt_cents
      + coalesce((select sum(game.aircraft_value_cents(m, s, x.built_year, game.world_year(p_world), x.condition_pct))
                    from public.aircraft x join public.aircraft_models m on m.id = x.model_id
                   where x.airline_id = a.id and x.ownership = 'owned' and x.status not in ('sold','returned')), 0)
      + greatest(0, coalesce((select sum(ds.revenue_cents - ds.opex_cents) from public.daily_stats ds
                   where ds.airline_id = a.id and ds.game_day >= (game.game_time(p_world, game.now()) at time zone 'UTC')::date - 30), 0)) * 36
    )::bigint
  from public.airlines a join public.airline_finances f on f.airline_id = a.id left join public.profiles p on p.id = a.owner_id
  where a.world_id = p_world
  order by 14 desc;
end $$;

create or replace function public.send_chat(p_world uuid, p_body text)
returns void language plpgsql security definer set search_path = public, game as $$
begin
  perform game.require_world_member(p_world);
  insert into public.chat_messages (world_id, user_id, body) values (p_world, auth.uid(), left(trim(p_body), 500));
end $$;

create or replace function public.mark_notifications_read(p_airline uuid)
returns void language plpgsql security definer set search_path = public, game as $$
begin
  if not game.is_airline_member(p_airline) then raise exception 'not_authorized_for_airline' using errcode = '42501'; end if;
  update public.notifications set read_at = now() where airline_id = p_airline and read_at is null;
end $$;

-- Tables holding world data, in restore (foreign-key) order.
create or replace function game.world_tables() returns text[]
language sql immutable as $$
  select array['worlds','world_settings','world_members','airlines','airline_members','airline_finances','ledger_entries',
    'airport_access','airport_facilities','market_listings','aircraft','aircraft_financials','aircraft_history',
    'maintenance_records','leases','loans','routes','flights','flight_financials','jobs','flight_manifest','market_demand',
    'airline_agreements','world_events','world_activity','chat_messages','notifications','achievements','daily_stats',
    'simulation_checkpoints','action_log']
$$;

create or replace function game.world_rows(p_table text, p_world uuid) returns jsonb
language plpgsql stable as $$
declare v jsonb; v_where text;
begin
  v_where := case p_table
    when 'worlds' then 'x.id = $1'
    when 'airline_members' then 'x.airline_id in (select id from public.airlines where world_id = $1)'
    when 'aircraft_financials' then 'x.airline_id in (select id from public.airlines where world_id = $1)'
    when 'flight_financials' then 'x.airline_id in (select id from public.airlines where world_id = $1)'
    when 'action_log' then 'x.airline_id in (select id from public.airlines where world_id = $1)'
    else 'x.world_id = $1' end;
  execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from public.%I x where ' || v_where, p_table)
    into v using p_world;
  return v;
end $$;

-- Full JSON export of one world (owner only). Restore with game.restore_world (SQL editor / service role).
create or replace function public.export_world(p_world uuid)
returns jsonb language plpgsql security definer set search_path = public, game as $$
declare v jsonb; t text;
begin
  perform game.require_user();
  if not exists (select 1 from public.worlds where id = p_world and owner_id = auth.uid()) then
    raise exception 'only_world_owner_can_export' using errcode = '42501';
  end if;
  perform game.process_world(p_world, 'export', 400);
  v := jsonb_build_object('format', 'global-airline-tycoon-world', 'version', 1, 'exported_at', now(), 'world_id', p_world,
    'schema_versions', (select jsonb_agg(version order by version) from public.schema_migrations_app),
    'profiles', (select coalesce(jsonb_agg(to_jsonb(p)), '[]') from public.profiles p
                  where p.id in (select user_id from public.world_members where world_id = p_world)));
  foreach t in array game.world_tables() loop
    v := v || jsonb_build_object(t, game.world_rows(t, p_world));
  end loop;
  return v;
end $$;

-- Restore a world export. Never overwrites: refuses if the world id already exists.
-- Run from the Supabase SQL editor:  select game.restore_world('<paste json>'::jsonb);
create or replace function game.restore_world(p_backup jsonb) returns jsonb
language plpgsql as $$
declare t text; v_world uuid := (p_backup->>'world_id')::uuid; v_counts jsonb := '{}'::jsonb; v_n int; seq record;
begin
  if p_backup->>'format' <> 'global-airline-tycoon-world' then raise exception 'not a world backup'; end if;
  if exists (select 1 from public.worlds where id = v_world) then
    raise exception 'world % already exists - restore refuses to overwrite. Delete or archive it first, or restore into another project.', v_world;
  end if;
  insert into public.profiles select * from jsonb_populate_recordset(null::public.profiles, coalesce(p_backup->'profiles', '[]'))
  on conflict (id) do nothing;
  foreach t in array game.world_tables() loop
    execute format('insert into public.%I select * from jsonb_populate_recordset(null::public.%I, $1)', t, t)
      using coalesce(p_backup->t, '[]'::jsonb);
    get diagnostics v_n = row_count;
    v_counts := v_counts || jsonb_build_object(t, v_n);
  end loop;
  -- keep identity sequences ahead of restored ids
  for seq in select c.relname as tbl from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public' and c.relname in ('ledger_entries','jobs','aircraft_history','maintenance_records',
                    'world_activity','chat_messages','notifications','simulation_events') loop
    execute format('select setval(pg_get_serial_sequence(''public.%I'', ''id''), greatest((select coalesce(max(id), 1) from public.%I), 1))', seq.tbl, seq.tbl);
  end loop;
  return v_counts;
end $$;

insert into public.schema_migrations_app (version, note) values ('20261209000500', 'actions') on conflict do nothing;
