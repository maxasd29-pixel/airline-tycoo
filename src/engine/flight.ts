/**
 * Flight economics & performance - client mirror of the SQL engine
 * (game.flight_quote, game.fare_cents, game.cargo_cents, game.max_range_km ...).
 * The server is authoritative; the client uses this for instant previews.
 */
import { CARGO_TYPE_MULTIPLIER, PAX_CLASS_MULTIPLIER, tierConst, type WorldSettings } from './constants';

export interface AircraftModel {
  id: string;
  manufacturer: string;
  family: string;
  model: string;
  category: 'ga' | 'commuter' | 'turboprop' | 'regional_jet' | 'narrowbody' | 'widebody' | 'freighter';
  silhouette: string;
  seats: number;
  seats_max: number;
  reference_config: string;
  cargo_kg: number;
  range_km: number;
  cruise_kmh: number;
  fuel_kg_h: number;
  mtow_kg: number;
  runway_class: number;
  crew_cockpit: number;
  crew_cabin: number;
  turnaround_min: number;
  intro_year: number;
  production_status: 'in_production' | 'out_of_production';
  availability: string;
  ref_value_musd: number;
  unlock_level: number;
  mx_interval_h: number;
  mx_downtime_h: number;
  mx_cost_bh_usd: number;
  reliability: number;
  spec_source?: string;
}

export type FlightKind = 'manual' | 'scheduled' | 'reposition';

export interface FlightQuote {
  airborne_min: number;
  block_min: number;
  load_frac: number;
  fuel_kg: number;
  fuel_cents: number;
  crew_cents: number;
  maintenance_cents: number;
  landing_cents: number;
  handling_cents: number;
  total_cents: number;
  max_range_km: number;
}

/** SQL numeric round(): half away from zero, with a guard against float noise. */
export function sqlRound(x: number, digits = 0): number {
  const f = 10 ** digits;
  const v = x * f;
  const r = Math.sign(v) * Math.round(Math.abs(v) + 1e-9);
  return r / f;
}

export function climbDescentMin(category: string): number {
  switch (category) {
    case 'ga': return 6;
    case 'commuter': return 10;
    case 'turboprop': return 14;
    case 'regional_jet': return 18;
    case 'narrowbody': return 22;
    case 'freighter': return 24;
    default: return 28;
  }
}

/** Cockpit pay multiplier by aircraft class (mirror of game.crew_rate_mult). */
export function crewRateMult(category: string): number {
  switch (category) {
    case 'ga': return 0.35;
    case 'commuter': return 0.5;
    case 'turboprop': return 0.75;
    case 'regional_jet': return 0.85;
    case 'narrowbody': return 1.0;
    case 'freighter': return 1.1;
    default: return 1.3;
  }
}

export function taxiMin(category: string): number {
  switch (category) {
    case 'ga': return 6;
    case 'commuter': return 10;
    case 'widebody': return 20;
    default: return 15;
  }
}

export function fareCents(s: WorldSettings, km: number, paxClass = 'economy'): number {
  const base = s.fare_base_cents + s.fare_per_km_cents * Math.min(km, 2000) + s.fare_per_km_long_cents * Math.max(km - 2000, 0);
  return sqlRound(base * (PAX_CLASS_MULTIPLIER[paxClass] ?? 1));
}

export function cargoCents(s: WorldSettings, km: number, kg: number, type = 'standard'): number {
  return sqlRound((s.cargo_base_cents_per_kg + s.cargo_per_km_cents_per_kg * km) * kg * (CARGO_TYPE_MULTIPLIER[type] ?? 1));
}

export function loadFraction(seats: number, cargoCap: number, pax: number, cargo: number): number {
  return Math.max(seats > 0 ? pax / seats : 0, cargoCap > 0 ? cargo / cargoCap : 0);
}

/** Practical range is quoted at reference payload; lighter loads gain up to +10 %. */
export function maxRangeKm(m: Pick<AircraftModel, 'range_km'>, loadFrac: number): number {
  return m.range_km * (1 + 0.1 * (1 - Math.min(1, Math.max(0, loadFrac))));
}

export function flightQuote(
  m: AircraftModel,
  s: WorldSettings,
  km: number,
  pax: number,
  cargoKg: number,
  seats: number,
  cargoCap: number,
  originTier: number,
  destTier: number,
  condition: number,
  kind: FlightKind,
): FlightQuote {
  const air = (km / m.cruise_kmh) * 60 + climbDescentMin(m.category);
  const taxi = taxiMin(m.category);
  const block = air + taxi;
  const bh = block / 60;
  const load = loadFraction(seats, cargoCap, pax, cargoKg);
  const fuelKg = m.fuel_kg_h * (air / 60) * (0.9 + 0.1 * load) + m.fuel_kg_h * (taxi / 60) * 0.25;
  const fuel = sqlRound(fuelKg * s.fuel_price_cents_per_kg);
  const cockpit = m.crew_cockpit * (bh > 8 ? 1.5 : 1) * crewRateMult(m.category);
  const crew = sqlRound(bh * (cockpit * s.crew_cockpit_cents_per_h + m.crew_cabin * s.crew_cabin_cents_per_h));
  const mx = sqlRound(bh * m.mx_cost_bh_usd * 100 * s.maintenance_multiplier * (1 + (100 - condition) / 200));
  const landing = Math.max(tierConst.landingMinCents(destTier), sqlRound((tierConst.landingPerTonneCents(destTier) * m.mtow_kg) / 1000));
  const handling =
    kind === 'reposition' ? 0 : sqlRound(pax * tierConst.handlingPaxCents(destTier) + (cargoKg / 1000) * tierConst.handlingTonneCents(destTier));
  return {
    airborne_min: sqlRound(air, 2),
    block_min: sqlRound(block, 2),
    load_frac: sqlRound(load, 4),
    fuel_kg: sqlRound(fuelKg),
    fuel_cents: fuel,
    crew_cents: crew,
    maintenance_cents: mx,
    landing_cents: landing,
    handling_cents: handling,
    total_cents: fuel + crew + mx + landing + handling,
    max_range_km: sqlRound(maxRangeKm(m, load), 1),
  };
}

/** Real-world seconds a flight takes at the given world speed. */
export function realSeconds(blockGameMinutes: number, simSpeed: number): number {
  return (blockGameMinutes * 60) / simSpeed;
}

/** Simulated market value (mirror of game.aircraft_value_cents). */
export function aircraftValueCents(m: AircraftModel, s: WorldSettings, builtYear: number, gameYear: number, condition: number): number {
  const base = m.ref_value_musd * 100_000_000 * s.price_scale;
  const age = Math.max(0, gameYear - builtYear);
  const refAge = m.production_status === 'in_production' ? 0 : Math.min(25, Math.max(5, Math.trunc((gameYear - m.intro_year) / 2)));
  return sqlRound((base * Math.max(0.2, 0.96 ** age)) / Math.max(0.2, 0.96 ** refAge) * (0.7 + (0.3 * condition) / 100));
}

/** Daily one-way origin-destination demand (mirror of game.od_daily_demand, without seasonality). */
export function odDailyDemand(s: WorldSettings, tierO: number, tierD: number, km: number): number {
  const short = km < 150 ? 0.4 + km / 250 : 1;
  return (2.25 * s.demand_multiplier * tierConst.demandWeight(tierO) * tierConst.demandWeight(tierD)) / (1 + (km / 1500) ** 1.2) * short;
}

/** Consolidation bonus rule: every job ends at this flight's destination and the aircraft is full. */
export function qualifiesForConsolidation(
  jobs: { kind: 'pax' | 'cargo'; quantity: number; weight_kg: number; dest_id: number }[],
  destId: number,
  seats: number,
  cargoCap: number,
): boolean {
  if (jobs.length === 0) return false;
  if (jobs.some((j) => j.dest_id !== destId)) return false;
  const pax = jobs.reduce((a, j) => a + (j.kind === 'pax' ? j.quantity : 0), 0);
  const kg = jobs.reduce((a, j) => a + (j.kind === 'cargo' ? j.weight_kg : 0), 0);
  return (seats > 0 && pax === seats) || (seats === 0 && kg >= cargoCap * 0.95);
}

/* ---------------------------------------------------------------- cabins (Phase 3)
 * Mirrors the SQL rules in 20261210000100_phase3_cabins_acmi_jobs.sql. */
export const PAX_CLASS_FACTOR: Record<string, number> = { economy: 1, premium_economy: 1.6, business: 3.0, first: 5.0 };

export const CLASS_UNITS = { economy: 1, premium_economy: 1.3, business: 2.5, first: 4.5 } as const;

export function cabinUnits(y: number, pe: number, j: number, f: number): number {
  return y + 1.3 * pe + 2.5 * j + 4.5 * f;
}

export function allowedClasses(category: string): string[] {
  if (category === 'widebody') return ['economy', 'premium_economy', 'business', 'first'];
  if (category === 'narrowbody' || category === 'regional_jet') return ['economy', 'premium_economy', 'business'];
  if (category === 'freighter') return [];
  return ['economy'];
}

export function reconfigCostCents(
  from: { y: number; pe: number; j: number; f: number },
  to: { y: number; pe: number; j: number; f: number },
  priceScale: number,
): { cost: number; hours: number; changed: number } {
  const changed = Math.abs(to.y - from.y) + Math.abs(to.pe - from.pe) + Math.abs(to.j - from.j) + Math.abs(to.f - from.f);
  const cost = Math.round(
    (Math.abs(to.y - from.y) * 80000 + Math.abs(to.pe - from.pe) * 250000 + Math.abs(to.j - from.j) * 900000 + Math.abs(to.f - from.f) * 2000000) *
      (priceScale / 0.1),
  );
  return { cost, hours: Math.min(72, 12 + 0.2 * changed), changed };
}

export function interiorCostCents(seatsMax: number, current: number, target: number, priceScale: number): number {
  return Math.round(seatsMax * 60000 * (target - current) * (1 + 0.5 * (target - 1)) * (priceScale / 0.1));
}

/**
 * Which premium jobs get a seat in their class (or better)? Jobs that don't are
 * "downgraded" and pay the economy fare. Same greedy order as the server.
 */
export function downgradedJobs(
  jobs: { id: number; kind: string; pax_class: string | null; quantity: number; payout_cents: number }[],
  seats: { pe: number; j: number; f: number },
): Set<number> {
  let sf = seats.f, sj = seats.j, spe = seats.pe;
  const order: Record<string, number> = { first: 1, business: 2, premium_economy: 3 };
  const down = new Set<number>();
  const prem = jobs.filter((x) => x.kind === 'pax' && x.pax_class && x.pax_class !== 'economy')
    .sort((a, b) => order[a.pax_class!] - order[b.pax_class!] || b.payout_cents - a.payout_cents);
  for (const x of prem) {
    let need = x.quantity;
    if (x.pax_class === 'first' && sf >= need) { sf -= need; need = 0; }
    else if (x.pax_class === 'business' && sj + sf >= need) { const t = Math.min(sj, need); sj -= t; need -= t; sf -= need; need = 0; }
    else if (x.pax_class === 'premium_economy' && spe + sj + sf >= need) {
      let t = Math.min(spe, need); spe -= t; need -= t;
      t = Math.min(sj, need); sj -= t; need -= t;
      sf -= need; need = 0;
    }
    if (need > 0) down.add(x.id);
  }
  return down;
}
