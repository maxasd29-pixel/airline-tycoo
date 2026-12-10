/**
 * Reproducible balance simulations (seeded RNG, no network). They check the
 * economy targets from the design brief rather than exact numbers, so balance
 * values in world_settings can be tuned without rewriting tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_SETTINGS } from '../src/engine/constants';
import { flightQuote, fareCents, cargoCents, odDailyDemand, aircraftValueCents, climbDescentMin, taxiMin, type AircraftModel } from '../src/engine/flight';

const models: AircraftModel[] = JSON.parse(readFileSync(new URL('../src/data/aircraft.json', import.meta.url), 'utf8'));
const M = (id: string) => models.find((m) => m.id === id)!;
const S = DEFAULT_SETTINGS;

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

/** Manual-dispatch session: two starter Caravans flying 150-500 km hops at 55-100% load. */
function simulateStarter(flights: number, seed = 42) {
  const r = rng(seed);
  const m = M('c208b');
  let cash = S.starting_cash_cents;
  let profit = 0;
  for (let i = 0; i < flights; i++) {
    const km = 150 + r() * 350;
    const pax = Math.round(m.seats * (0.55 + r() * 0.45));
    const cargo = Math.round(r() * 250);
    const q = flightQuote(m, S, km, pax, cargo, m.seats, m.cargo_kg, 3, 2, 80, 'manual');
    const rev = pax * fareCents(S, km) + cargoCents(S, km, cargo);
    cash += rev - q.total_cents;
    profit += rev - q.total_cents;
  }
  return { cash, profit, perFlight: profit / flights };
}

test('a small regional airline can become profitable', () => {
  const s = simulateStarter(200);
  assert.ok(s.perFlight > 0, `average profit per flight ${s.perFlight / 100}`);
});

test('expansion requires meaningful investment but progress is not impossibly slow', () => {
  const s = simulateStarter(400);
  const caravan = aircraftValueCents(M('c208b'), S, 2014, 2026, 80);
  const flightsToPayback = caravan / s.perFlight;
  // A used Caravan should cost "a few dozen to a few hundred" flights of profit.
  assert.ok(flightsToPayback > 30, `payback ${flightsToPayback.toFixed(0)} flights is too fast`);
  assert.ok(flightsToPayback < 600, `payback ${flightsToPayback.toFixed(0)} flights is too slow`);
});

test('poor decisions lose money: empty repositioning and nearly-empty long legs', () => {
  const m = M('c208b');
  const q = flightQuote(m, S, 900, 2, 0, m.seats, m.cargo_kg, 2, 2, 80, 'manual');
  assert.ok(2 * fareCents(S, 900) < q.total_cents);
  const big = M('b738');
  const q2 = flightQuote(big, S, 500, 30, 0, big.seats, big.cargo_kg, 3, 3, 90, 'scheduled');
  assert.ok(30 * fareCents(S, 500) < q2.total_cents, '737 with 30 passengers loses money');
});

test('long-haul aircraft are not automatically the most profitable per day', () => {
  // On a medium-density domestic pair, a narrowbody should out-earn a widebody per day.
  const km = 900;
  const demand = odDailyDemand(S, 4, 4, km); // one direction, pax/day
  const daily = (id: string) => {
    const m = M(id);
    const legMin = (km / m.cruise_kmh) * 60 + climbDescentMin(m.category) + taxiMin(m.category) + m.turnaround_min;
    const deps = 1440 / legMin; // legs per day (both directions)
    const pax = Math.min(m.seats, (demand * 2) / deps);
    const q = flightQuote(m, S, km, Math.round(pax), 0, m.seats, m.cargo_kg, 4, 4, 95, 'scheduled');
    return deps * (pax * fareCents(S, km) - q.total_cents);
  };
  assert.ok(daily('a20n') > daily('a388'), `A320neo ${daily('a20n')} vs A380 ${daily('a388')}`);
});

test('no free money: every flight has a positive cost, revenue only from carried load', () => {
  for (const m of models) {
    const q = flightQuote(m, S, Math.min(500, m.range_km), 0, 0, m.seats, m.cargo_kg, 3, 3, 100, 'reposition');
    assert.ok(q.total_cents > 0, m.id);
  }
});
