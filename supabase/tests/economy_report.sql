-- Prints a short balance report for the test world (used when tuning game balance).
select a.code, f.kind, count(*) flights, round(avg(f.distance_km)) avg_km, round(avg(f.pax),1) avg_pax,
       round(avg(ff.actual_revenue_cents)/100.0) avg_rev_usd, round(avg(ff.actual_cost_cents)/100.0) avg_cost_usd,
       round(avg(ff.actual_revenue_cents - ff.actual_cost_cents)/100.0) avg_profit_usd
  from public.flights f join public.flight_financials ff on ff.flight_id = f.id join public.airlines a on a.id = f.airline_id
 where f.status = 'completed' group by 1, 2 order by 1, 2;
select a.code, f.cash_cents/100 cash_usd, f.lifetime_revenue_cents/100 revenue_usd, f.lifetime_opex_cents/100 opex_usd,
       a.level, a.xp, round(a.reputation,1) rep
  from public.airline_finances f join public.airlines a on a.id = f.airline_id;
select r.fare_cents/100 fare_usd, game.airport_distance(r.origin_id, r.dest_id)::int km,
       (select iata from airports where id=r.origin_id) o, (select iata from airports where id=r.dest_id) d from routes r;
