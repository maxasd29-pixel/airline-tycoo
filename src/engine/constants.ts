/**
 * Gameplay constants shared by the client. The authoritative copies live in
 * supabase/migrations/20261209000300_engine.sql (game.tier_const etc.).
 * tests/engine-parity.test.ts verifies both produce identical quotes.
 * These are SIMULATED gameplay values, not real-world statistics.
 */

export type Tier = 1 | 2 | 3 | 4 | 5 | 6;

const T = (values: number[]) => (tier: number) => values[Math.max(1, Math.min(6, Math.trunc(tier))) - 1];

export const tierConst = {
  landingPerTonneCents: T([200, 300, 450, 650, 850, 1000]),
  landingMinCents: T([1000, 2500, 6000, 15000, 30000, 50000]),
  handlingPaxCents: T([300, 600, 900, 1300, 1700, 2000]),
  handlingTonneCents: T([1500, 2000, 2500, 3000, 3500, 4000]),
  accessFeeCents: T([500000, 2500000, 10000000, 40000000, 120000000, 300000000]),
  accessLevel: T([1, 1, 2, 4, 6, 8]),
  accessReputation: T([0, 0, 20, 35, 50, 60]),
  jobCap: T([6, 12, 18, 26, 36, 48]),
  demandWeight: T([1, 3, 8, 20, 45, 80]),
};

export const LEVEL_THRESHOLDS = [0, 300, 1500, 6000, 20000, 60000, 160000, 400000, 1000000, 2500000];

export function levelForXp(xp: number): number {
  let level = 1;
  LEVEL_THRESHOLDS.forEach((t, i) => {
    if (xp >= t) level = i + 1;
  });
  return level;
}

export function xpForNextLevel(level: number): number | null {
  return level < LEVEL_THRESHOLDS.length ? LEVEL_THRESHOLDS[level] : null;
}

/** Mirrors public.world_settings defaults (one centralized balancing config). */
export interface WorldSettings {
  sim_speed: number;
  offline_limit_hours: number;
  starting_cash_cents: number;
  price_scale: number;
  lease_rate_monthly: number;
  fuel_price_cents_per_kg: number;
  crew_cockpit_cents_per_h: number;
  crew_cabin_cents_per_h: number;
  fare_base_cents: number;
  fare_per_km_cents: number;
  fare_per_km_long_cents: number;
  cargo_base_cents_per_kg: number;
  cargo_per_km_cents_per_kg: number;
  consolidation_bonus: number;
  demand_multiplier: number;
  cargo_demand_multiplier: number;
  maintenance_multiplier: number;
  airport_access_multiplier: number;
  job_slot_game_minutes: number;
  route_unlock_level: number;
  loan_base_rate: number;
  xp_multiplier: number;
  ai_level: 'none' | 'light' | 'moderate' | 'heavy';
  event_frequency: number;
}

export const DEFAULT_SETTINGS: WorldSettings = {
  sim_speed: 12,
  offline_limit_hours: 48,
  starting_cash_cents: 200_000_000,
  price_scale: 0.1,
  lease_rate_monthly: 0.012,
  fuel_price_cents_per_kg: 85,
  crew_cockpit_cents_per_h: 20000,
  crew_cabin_cents_per_h: 5500,
  fare_base_cents: 5000,
  fare_per_km_cents: 14,
  fare_per_km_long_cents: 9,
  cargo_base_cents_per_kg: 40,
  cargo_per_km_cents_per_kg: 0.06,
  consolidation_bonus: 0.25,
  demand_multiplier: 1,
  cargo_demand_multiplier: 1,
  maintenance_multiplier: 1,
  airport_access_multiplier: 1,
  job_slot_game_minutes: 60,
  route_unlock_level: 3,
  loan_base_rate: 0.06,
  xp_multiplier: 1,
  ai_level: 'none',
  event_frequency: 0,
};

export const PAX_CLASS_MULTIPLIER: Record<string, number> = {
  economy: 1,
  premium_economy: 1.6,
  business: 3.0,
  first: 5.0,
};

export const CARGO_TYPE_MULTIPLIER: Record<string, number> = {
  standard: 1,
  express: 1.6,
  perishable: 1.4,
  high_value: 2.2,
  mail: 1.2,
  industrial: 0.8,
};

export const TIER_NAMES: Record<number, string> = {
  1: 'Local airfield',
  2: 'Regional airport',
  3: 'Domestic commercial',
  4: 'Major metropolitan',
  5: 'International hub',
  6: 'Global megahub',
};

export const RUNWAY_CLASS_NAMES: Record<number, string> = {
  0: 'Not operable (seaplane base)',
  1: 'Light / STOL',
  2: 'Regional turboprop',
  3: 'Regional jet & short narrowbody',
  4: 'Long narrowbody & mid widebody',
  5: 'Heavy widebody',
};
