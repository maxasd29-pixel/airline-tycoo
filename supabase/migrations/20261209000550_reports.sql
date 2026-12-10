-- =============================================================================
-- Read-only reporting RPCs (server-side aggregation so the browser never pages
-- through thousands of ledger rows) + airline identity updates.
-- =============================================================================

-- P&L by category for a window of game days (p_days null = all time)
create or replace function public.finance_summary(p_airline uuid, p_days int default null)
returns jsonb language plpgsql stable security definer set search_path = public, game as $$
declare a public.airlines; v_from timestamptz; v jsonb;
begin
  perform game.require_user();
  if not game.is_airline_member(p_airline) then raise exception 'not_authorized_for_airline' using errcode = '42501'; end if;
  select * into a from public.airlines where id = p_airline;
  -- convert "last N game days" into a real-time cutoff
  v_from := case when p_days is null then '-infinity'::timestamptz
                 else game.now() - game.real_interval(a.world_id, p_days * 1440) end;
  select jsonb_build_object(
    'by_category', coalesce(jsonb_object_agg(category, total), '{}'),
    'revenue_cents', coalesce(sum(total) filter (where kind = 'revenue'), 0),
    'opex_cents', coalesce(-sum(total) filter (where kind = 'opex'), 0),
    'capex_cents', coalesce(-sum(total) filter (where kind = 'capex'), 0),
    'financing_cents', coalesce(sum(total) filter (where kind = 'financing'), 0),
    'asset_sales_cents', coalesce(sum(total) filter (where kind = 'asset_sale'), 0))
  into v
  from (select category, kind, sum(amount_cents) total from public.ledger_entries
         where airline_id = p_airline and occurred_at >= v_from group by category, kind) x;
  return v || jsonb_build_object('from', v_from, 'days', p_days);
end $$;

-- Profitability per route (scheduled) and per origin/destination pair (manual)
create or replace function public.route_performance(p_airline uuid, p_days int default 30)
returns table (route_id uuid, origin_id bigint, dest_id bigint, flights bigint, pax bigint, cargo_kg bigint,
               seats_flown bigint, revenue_cents bigint, cost_cents bigint, profit_cents bigint)
language plpgsql stable security definer set search_path = public, game as $$
declare a public.airlines; v_from timestamptz;
begin
  perform game.require_user();
  if not game.is_airline_member(p_airline) then raise exception 'not_authorized_for_airline' using errcode = '42501'; end if;
  select * into a from public.airlines where id = p_airline;
  v_from := game.now() - game.real_interval(a.world_id, coalesce(p_days, 36500) * 1440);
  return query
  select f.route_id, least(f.origin_id, f.dest_id), greatest(f.origin_id, f.dest_id), count(*), sum(f.pax)::bigint,
         sum(f.cargo_kg)::bigint, sum(ac.seats)::bigint,
         sum(coalesce(ff.actual_revenue_cents, 0))::bigint, sum(coalesce(ff.actual_cost_cents, ff.expected_cost_cents))::bigint,
         sum(coalesce(ff.actual_revenue_cents, 0) - coalesce(ff.actual_cost_cents, ff.expected_cost_cents))::bigint
    from public.flights f join public.flight_financials ff on ff.flight_id = f.id join public.aircraft ac on ac.id = f.aircraft_id
   where f.airline_id = p_airline and f.status = 'completed' and f.depart_at >= v_from
   group by 1, 2, 3
   order by 10 desc;
end $$;

create or replace function public.airport_performance(p_airline uuid, p_days int default 30)
returns table (airport_id bigint, departures bigint, arrivals bigint, revenue_cents bigint, cost_cents bigint)
language plpgsql stable security definer set search_path = public, game as $$
declare a public.airlines; v_from timestamptz;
begin
  perform game.require_user();
  if not game.is_airline_member(p_airline) then raise exception 'not_authorized_for_airline' using errcode = '42501'; end if;
  select * into a from public.airlines where id = p_airline;
  v_from := game.now() - game.real_interval(a.world_id, coalesce(p_days, 36500) * 1440);
  return query
  with x as (
    select f.origin_id ap, 1 dep, 0 arr, 0::bigint rev, coalesce(ff.actual_cost_cents, ff.expected_cost_cents) cost
      from public.flights f join public.flight_financials ff on ff.flight_id = f.id
     where f.airline_id = p_airline and f.status = 'completed' and f.depart_at >= v_from
    union all
    select f.dest_id, 0, 1, coalesce(ff.actual_revenue_cents, 0), 0
      from public.flights f join public.flight_financials ff on ff.flight_id = f.id
     where f.airline_id = p_airline and f.status = 'completed' and f.depart_at >= v_from)
  select ap, sum(dep)::bigint, sum(arr)::bigint, sum(rev)::bigint, sum(cost)::bigint from x group by ap order by 4 desc;
end $$;

create or replace function public.update_airline_identity(p_airline uuid, p_color_primary text, p_color_secondary text,
  p_emblem jsonb, p_business_model text)
returns void language plpgsql security definer set search_path = public, game as $$
declare a public.airlines;
begin
  a := game.require_perm(p_airline, 'admin');
  if p_business_model is not null and p_business_model not in
     ('ultra_low_cost','low_cost','regional','full_service','premium_international','cargo','hybrid') then
    raise exception 'invalid_business_model';
  end if;
  update public.airlines set
    color_primary = coalesce(p_color_primary, color_primary),
    color_secondary = coalesce(p_color_secondary, color_secondary),
    emblem = coalesce(p_emblem, emblem),
    business_model = coalesce(p_business_model, business_model)
  where id = p_airline;
end $$;

grant execute on function public.finance_summary(uuid, int), public.route_performance(uuid, int),
  public.airport_performance(uuid, int), public.update_airline_identity(uuid, text, text, jsonb, text) to authenticated;
revoke execute on function public.finance_summary(uuid, int), public.route_performance(uuid, int),
  public.airport_performance(uuid, int), public.update_airline_identity(uuid, text, text, jsonb, text) from public;

insert into public.schema_migrations_app (version, note) values ('20261209000550', 'reports') on conflict do nothing;
