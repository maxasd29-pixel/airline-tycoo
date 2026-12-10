/** Row shapes returned by Supabase (subset of columns the UI uses). */

export interface Profile {
  id: string;
  github_username: string | null;
  display_name: string;
  avatar_url: string | null;
}

export interface WorldSummary {
  world_id: string;
  name: string;
  role: 'owner' | 'member';
  status: 'approved' | 'pending';
  mode: 'competitive' | 'cooperative';
  owner_name: string | null;
  invite_code: string | null;
  member_count: number;
  has_airline: boolean;
}

export interface World {
  id: string;
  name: string;
  owner_id: string;
  invite_code: string;
  mode: 'competitive' | 'cooperative';
  status: 'active' | 'paused' | 'archived';
  real_epoch: string;
  game_epoch: string;
}

export interface Airline {
  id: string;
  world_id: string;
  owner_id: string;
  name: string;
  code: string;
  color_primary: string;
  color_secondary: string;
  emblem: { shape?: string; glyph?: string };
  hq_airport_id: number;
  business_model: string;
  reputation: number;
  level: number;
  xp: number;
  last_seen_at: string;
  created_at: string;
}

export interface Finances {
  airline_id: string;
  cash_cents: number;
  debt_cents: number;
  lifetime_revenue_cents: number;
  lifetime_opex_cents: number;
  lifetime_capex_cents: number;
  passengers_carried: number;
  cargo_kg_carried: number;
  flights_completed: number;
  rpk: number;
  ask: number;
  updated_at: string;
}

export interface Aircraft {
  id: string;
  world_id: string;
  airline_id: string;
  model_id: string;
  registration: string;
  nickname: string | null;
  ownership: 'owned' | 'leased' | 'acmi';
  status: 'delivery' | 'idle' | 'flying' | 'maintenance' | 'sold' | 'returned';
  location_airport_id: number | null;
  current_flight_id: string | null;
  available_at: string;
  seats: number;
  cargo_kg: number;
  built_year: number;
  condition_pct: number;
  total_hours: number;
  total_cycles: number;
  hours_since_check: number;
  livery: { primary?: string; secondary?: string; tail?: string };
  route_id: string | null;
  acquired_at: string;
  seats_y: number;
  seats_pe: number;
  seats_j: number;
  seats_f: number;
  interior_level: number;
  acmi_end_at: string | null;
  acmi_daily_cents: number | null;
}

export interface Flight {
  id: string;
  world_id: string;
  airline_id: string;
  aircraft_id: string;
  route_id: string | null;
  kind: 'manual' | 'scheduled' | 'reposition';
  origin_id: number;
  dest_id: number;
  distance_km: number;
  depart_at: string;
  arrive_at: string;
  block_game_minutes: number;
  pax: number;
  cargo_kg: number;
  status: 'enroute' | 'completed' | 'cancelled';
}

export interface Job {
  id: number;
  kind: 'pax' | 'cargo';
  pax_class: string | null;
  cargo_type: string | null;
  quantity: number;
  weight_kg: number;
  origin_id: number;
  dest_id: number;
  current_airport_id: number;
  distance_km: number;
  payout_cents: number;
  expires_at: string;
  status: 'available' | 'in_flight' | 'held' | 'delivered' | 'expired';
  holder_airline_id: string | null;
  legs: number;
}

export const INTERIOR_NAMES = ['Standard', 'Comfort', 'Premium'];

export interface Route {
  id: string;
  world_id: string;
  airline_id: string;
  origin_id: number;
  dest_id: number;
  aircraft_id: string | null;
  fare_cents: number;
  cargo_enabled: boolean;
  min_load_factor: number;
  min_departure_interval_game_min: number | null;
  auto_maintenance: boolean;
  status: 'active' | 'suspended' | 'deleted';
  suspended_reason: string | null;
  last_departure_at: string | null;
  created_at: string;
}

export interface AirportAccess {
  airline_id: string;
  airport_id: number;
  kind: string;
  unlocked_at: string;
}

export interface Listing {
  id: string;
  model_id: string;
  built_year: number;
  flight_hours: number;
  flight_cycles: number;
  condition_pct: number;
  price_cents: number;
  lease_monthly_cents: number;
  delivery_game_hours: number;
  expires_at: string;
  sold_to_airline_id: string | null;
}

export interface Notification {
  id: number;
  kind: string;
  title: string;
  body: string | null;
  created_at: string;
  read_at: string | null;
}

export interface LedgerEntry {
  id: number;
  occurred_at: string;
  category: string;
  kind: string;
  amount_cents: number;
  balance_after_cents: number;
  memo: string | null;
  ref_type: string | null;
  ref_id: string | null;
}

export interface Activity {
  id: number;
  airline_id: string | null;
  kind: string;
  message: string;
  created_at: string;
}

export interface DailyStat {
  game_day: string;
  revenue_cents: number;
  opex_cents: number;
  flights: number;
  passengers: number;
  cargo_kg: number;
  rpk: number;
  ask: number;
  cash_end_cents: number | null;
}

/** Full airport row from the database (search results, profiles). */
export interface AirportRow {
  id: number;
  ident: string;
  icao: string | null;
  iata: string | null;
  name: string;
  municipality: string | null;
  served_city: string | null;
  iso_country: string;
  iso_region: string | null;
  region_name: string | null;
  lat: number;
  lon: number;
  elevation_ft: number | null;
  facility_type: string;
  scheduled_service: boolean;
  tier: number;
  tier_basis: string | null;
  network: boolean;
  max_runway_class: number;
  runway_basis: string | null;
  data_sources: string;
  wikipedia_link: string | null;
}
