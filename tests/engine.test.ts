import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { distanceKm, greatCirclePath, interpolate, bearing } from '../src/engine/geo';
import { DEFAULT_SETTINGS, levelForXp } from '../src/engine/constants';
import { flightQuote, fareCents, cargoCents, maxRangeKm, qualifiesForConsolidation, aircraftValueCents, type AircraftModel } from '../src/engine/flight';
import { flightProgress, makeAnchor, serverNow, gameTimeAt } from '../src/engine/clock';

const models: AircraftModel[] = JSON.parse(readFileSync(new URL('../src/data/aircraft.json', import.meta.url), 'utf8'));
const M = (id: string) => models.find((m) => m.id === id)!;
const S = DEFAULT_SETTINGS;

test('great-circle distances match known airport pairs', () => {
  // JFK - LHR ~ 5,540 km; CLT - ATL ~ 365 km; SYD - LAX ~ 12,050 km
  assert.ok(Math.abs(distanceKm(40.6394, -73.7793, 51.4706, -0.4619) - 5540) < 30);
  assert.ok(Math.abs(distanceKm(35.214, -80.9431, 33.6367, -84.4281) - 365) < 10);
  assert.ok(Math.abs(distanceKm(-33.9461, 151.1772, 33.9425, -118.4081) - 12050) < 60);
});

test('great-circle path across the international date line is continuous', () => {
  // Tokyo HND -> Honolulu HNL crosses 180 deg
  const path = greatCirclePath(35.5523, 139.78, 21.3187, -157.9225);
  for (let i = 1; i < path.length; i++) assert.ok(Math.abs(path[i][0] - path[i - 1][0]) < 20, 'no 360 deg jump');
  assert.ok(path[path.length - 1][0] > 180, 'longitudes are unwrapped past 180');
  const mid = interpolate(35.5523, 139.78, 21.3187, -157.9225, 0.5);
  assert.ok(mid[1] > 170 || mid[1] < -170, 'midpoint lies near the date line');
});

test('bearing points the right way', () => {
  assert.ok(Math.abs(bearing(0, 0, 10, 0) - 0) < 1e-6);
  assert.ok(Math.abs(bearing(0, 0, 0, 10) - 90) < 1e-6);
});

test('catalog has 60+ variants with sane real-world reference specs', () => {
  assert.ok(models.length >= 60, `${models.length} aircraft`);
  const ids = new Set(models.map((m) => m.id));
  assert.equal(ids.size, models.length);
  for (const m of models) {
    assert.ok(m.range_km > 300 && m.range_km < 17000, m.id);
    assert.ok(m.cruise_kmh > 150 && m.cruise_kmh < 1000, m.id);
    assert.ok(m.seats > 0 || m.category === 'freighter', m.id);
    assert.ok(m.unlock_level >= 1 && m.unlock_level <= 10, m.id);
  }
  assert.ok(new Set(models.map((m) => m.silhouette)).size >= 8, 'distinct silhouettes');
  assert.notEqual(M('c208').silhouette, M('a388').silhouette);
});

test('fares grow with distance and premium classes pay more', () => {
  assert.ok(fareCents(S, 300) < fareCents(S, 1000));
  assert.ok(fareCents(S, 1000, 'business') === Math.round(fareCents(S, 1000) * 3));
  assert.ok(cargoCents(S, 500, 100, 'express') > cargoCents(S, 500, 100, 'standard'));
});

test('range check depends on payload', () => {
  const m = M('c208b');
  assert.ok(maxRangeKm(m, 0) > maxRangeKm(m, 1));
  assert.equal(maxRangeKm(m, 1), m.range_km);
});

test('a turboprop beats a big jet on a thin regional route (no automatic "bigger is better")', () => {
  const km = 400;
  const pax = 40; // thin market
  const profit = (id: string) => {
    const m = M(id);
    const load = Math.min(pax, m.seats);
    const q = flightQuote(m, S, km, load, 0, m.seats, m.cargo_kg, 3, 3, 90, 'scheduled');
    return load * fareCents(S, km) - q.total_cents;
  };
  assert.ok(profit('at46') > profit('b738'), 'ATR 42 more profitable than 737-800 with 40 pax');
  assert.ok(profit('at46') > profit('b789'), 'ATR 42 more profitable than 787-9');
});

test('a widebody wins on a dense long-haul route', () => {
  const km = 5500;
  const q1 = flightQuote(M('b789'), S, km, 290, 10000, 290, 17000, 6, 6, 100, 'scheduled');
  const q2 = flightQuote(M('a21l'), S, km, 180, 2500, 180, 2500, 6, 6, 100, 'scheduled');
  const p1 = 290 * fareCents(S, km) + cargoCents(S, km, 10000) - q1.total_cents;
  const p2 = 180 * fareCents(S, km) + cargoCents(S, km, 2500) - q2.total_cents;
  assert.ok(p1 > p2);
});

test('a full small aircraft on a short hop is profitable, an empty one loses money', () => {
  const m = M('c208b');
  const q = flightQuote(m, S, 250, 12, 200, m.seats, m.cargo_kg, 3, 2, 82, 'manual');
  assert.ok(12 * fareCents(S, 250) + cargoCents(S, 250, 200) > q.total_cents);
  const empty = flightQuote(m, S, 250, 0, 0, m.seats, m.cargo_kg, 3, 2, 82, 'reposition');
  assert.ok(empty.total_cents > 0);
});

test('consolidation bonus only when full and single-destination', () => {
  const jobs = [
    { kind: 'pax' as const, quantity: 8, weight_kg: 0, dest_id: 7 },
    { kind: 'pax' as const, quantity: 4, weight_kg: 0, dest_id: 7 },
  ];
  assert.equal(qualifiesForConsolidation(jobs, 7, 12, 450), true);
  assert.equal(qualifiesForConsolidation(jobs, 7, 13, 450), false);
  assert.equal(qualifiesForConsolidation([...jobs.slice(0, 1), { ...jobs[1], dest_id: 9 }], 7, 12, 450), false);
});

test('aircraft depreciate with age and condition', () => {
  const m = M('a20n');
  const fresh = aircraftValueCents(m, S, 2026, 2026, 100);
  const old = aircraftValueCents(m, S, 2016, 2026, 70);
  assert.ok(old < fresh * 0.7);
  assert.equal(fresh, Math.round(m.ref_value_musd * 100_000_000 * S.price_scale));
});

test('levels follow thresholds', () => {
  assert.equal(levelForXp(0), 1);
  assert.equal(levelForXp(299), 1);
  assert.equal(levelForXp(300), 2);
  assert.equal(levelForXp(3_000_000), 10);
});

test('clock: game time comes from the server anchor, not the device clock', () => {
  const a = makeAnchor({ server_now: '2026-12-09T12:00:00Z', real_epoch: '2026-12-09T10:00:00Z', game_epoch: '2026-01-01T06:00:00Z', sim_speed: 12 }, 1000);
  const now = serverNow(a, 61_000); // 60 s of monotonic time later
  assert.equal(now, Date.parse('2026-12-09T12:01:00Z'));
  assert.equal(gameTimeAt(a, now) - Date.parse('2026-01-01T06:00:00Z'), (2 * 3600 + 60) * 1000 * 12);
  assert.equal(flightProgress(0, 100, 50), 0.5);
  assert.equal(flightProgress(0, 100, 500), 1);
});

import { cabinUnits, allowedClasses, downgradedJobs } from '../src/engine/flight';

test('cabin rules: seat units, allowed classes, downgrades', () => {
  assert.equal(cabinUnits(60, 0, 8, 0), 80);
  assert.deepEqual(allowedClasses('commuter'), ['economy']);
  assert.ok(allowedClasses('widebody').includes('first'));
  const jobs = [
    { id: 1, kind: 'pax', pax_class: 'business', quantity: 4, payout_cents: 900 },
    { id: 2, kind: 'pax', pax_class: 'business', quantity: 6, payout_cents: 500 },
    { id: 3, kind: 'pax', pax_class: 'premium_economy', quantity: 2, payout_cents: 300 },
    { id: 4, kind: 'pax', pax_class: 'economy', quantity: 9, payout_cents: 100 },
  ];
  const down = downgradedJobs(jobs, { pe: 0, j: 8, f: 0 });
  assert.deepEqual([...down].sort(), [2]);          // the 6-person group no longer fits in business
  assert.equal(downgradedJobs(jobs, { pe: 0, j: 0, f: 0 }).size, 3); // economy-only aircraft: all premium pay economy fare
});
