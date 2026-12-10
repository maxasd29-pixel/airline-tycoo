-- Emits SQL-engine quotes as JSON so tests/engine-parity.test.ts can verify the
-- TypeScript engine gives identical results.
with cases(model, km, pax, cargo, ot, dt, cond, kind) as (values
  ('c208b', 180.0, 12, 300, 2, 3, 82.0, 'manual'),
  ('c208b', 950.0, 4, 0, 3, 2, 60.0, 'manual'),
  ('dhc6', 300.0, 0, 0, 1, 1, 100.0, 'reposition'),
  ('at76', 520.0, 70, 800, 3, 4, 90.0, 'scheduled'),
  ('e175', 1100.0, 60, 500, 4, 4, 95.0, 'scheduled'),
  ('a20n', 2400.0, 165, 2500, 5, 6, 100.0, 'manual'),
  ('b738f', 1800.0, 0, 20000, 4, 5, 75.0, 'scheduled'),
  ('b789', 8900.0, 250, 10000, 6, 6, 100.0, 'scheduled'),
  ('a388', 11000.0, 500, 9000, 6, 6, 88.0, 'scheduled'),
  ('c172', 120.0, 2, 20, 1, 1, 70.0, 'manual'))
select jsonb_pretty(jsonb_agg(jsonb_build_object(
  'model', c.model, 'km', c.km, 'pax', c.pax, 'cargo', c.cargo, 'origin_tier', c.ot, 'dest_tier', c.dt,
  'condition', c.cond, 'kind', c.kind,
  'fare_economy', game.fare_cents(sx.ws, c.km::numeric, 'economy'),
  'fare_business', game.fare_cents(sx.ws, c.km::numeric, 'business'),
  'cargo_express_100kg', game.cargo_cents(sx.ws, c.km::numeric, 100, 'express'),
  'quote', game.flight_quote(m, sx.ws, c.km::numeric, c.pax, c.cargo, m.seats, m.cargo_kg, c.ot, c.dt, c.cond::numeric, c.kind))))
from cases c join public.aircraft_models m on m.id = c.model cross join lateral (select ws from public.world_settings ws limit 1) sx;
