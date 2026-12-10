/**
 * Static airport metadata for the map and lookups.
 * - airports-network.json (~4k scheduled-service airports) is downloaded ONCE and
 *   cached by the browser; it is never re-downloaded per page.
 * - Small airfields are split into 10x10 degree tiles that load only for the
 *   current viewport at high zoom.
 * - Anything else (e.g. an unlocked airfield outside the tiles already loaded) is
 *   fetched by id from the database, a handful of rows at a time.
 * The full 49k-row database is never sent to the browser.
 */
import { supabase } from './supabase';

export interface AirportLite {
  id: number;
  iata: string | null;
  icao: string | null;
  name: string;
  city: string;
  country: string;
  lat: number;
  lon: number;
  tier: number;
  cls: number;          // max aircraft compatibility class (0-5)
  network: boolean;
  continent?: string | null;
}

const byId = new Map<number, AirportLite>();
let networkList: AirportLite[] = [];
let networkPromise: Promise<AirportLite[]> | null = null;
const loadedTiles = new Map<string, AirportLite[]>();

const base = import.meta.env.BASE_URL;

function fromRow(r: any[], network: boolean): AirportLite {
  return { id: r[0], iata: r[1], icao: r[2], name: r[3], city: r[4], country: r[5], lat: r[6], lon: r[7], tier: r[8], cls: r[9], network, continent: r[10] ?? null };
}

export function loadNetworkAirports(): Promise<AirportLite[]> {
  if (!networkPromise) {
    networkPromise = fetch(`${base}data/airports-network.json`, { cache: 'force-cache' })
      .then((r) => {
        if (!r.ok) throw new Error(`airport data ${r.status}`);
        return r.json();
      })
      .then((j: { rows: any[][] }) => {
        networkList = j.rows.map((r) => fromRow(r, true));
        networkList.forEach((a) => byId.set(a.id, a));
        return networkList;
      })
      .catch((e) => {
        networkPromise = null;
        throw e;
      });
  }
  return networkPromise;
}

export function networkAirports(): AirportLite[] {
  return networkList;
}

export function airport(id: number | null | undefined): AirportLite | undefined {
  return id == null ? undefined : byId.get(Number(id));
}

export function airportLabel(id: number | null | undefined): string {
  const a = airport(id);
  if (!a) return id == null ? '-' : `#${id}`;
  return a.iata || a.icao || a.name;
}

/** Ensure the given ids are in the cache (fetches missing ones from the database). */
export async function ensureAirports(ids: number[]): Promise<void> {
  const missing = [...new Set(ids.map(Number))].filter((id) => !byId.has(id));
  for (let i = 0; i < missing.length; i += 200) {
    const chunk = missing.slice(i, i + 200);
    const { data } = await supabase
      .from('airports')
      .select('id,iata,icao,name,served_city,municipality,iso_country,lat,lon,tier,max_runway_class,network')
      .in('id', chunk);
    for (const r of data ?? []) {
      byId.set(r.id, {
        id: r.id, iata: r.iata, icao: r.icao, name: r.name, city: r.served_city || r.municipality || '',
        country: r.iso_country, lat: r.lat, lon: r.lon, tier: r.tier, cls: r.max_runway_class, network: r.network,
      });
    }
  }
}

function tileKey(lat: number, lon: number) {
  return `${Math.floor(lat / 10) * 10}_${Math.floor(lon / 10) * 10}`;
}

/** Loads the small-airfield tiles covering a bounding box (max ~24 tiles per call). */
export async function loadAirfieldsInView(west: number, south: number, east: number, north: number): Promise<AirportLite[]> {
  const keys: string[] = [];
  for (let lat = Math.floor(south / 10) * 10; lat <= north; lat += 10) {
    for (let lon = Math.floor(west / 10) * 10; lon <= east; lon += 10) {
      const wl = ((((lon + 180) % 360) + 360) % 360) - 180;
      keys.push(tileKey(Math.max(-90, Math.min(80, lat)), wl));
    }
  }
  const unique = [...new Set(keys)].slice(0, 24);
  await Promise.all(
    unique
      .filter((k) => !loadedTiles.has(k))
      .map(async (k) => {
        loadedTiles.set(k, []);
        const r = await fetch(`${base}data/ga/${k}.json`, { cache: 'force-cache' });
        if (!r.ok) return; // ocean tiles simply do not exist
        const j: { rows: any[][] } = await r.json();
        const rows = j.rows.map((x) => fromRow(x, false));
        rows.forEach((a) => byId.set(a.id, a));
        loadedTiles.set(k, rows);
      }),
  );
  return unique.flatMap((k) => loadedTiles.get(k) ?? []);
}

export function searchLocal(q: string, limit = 12): AirportLite[] {
  const s = q.trim().toLowerCase();
  if (!s) return [];
  const exact = networkList.filter((a) => a.iata?.toLowerCase() === s || a.icao?.toLowerCase() === s);
  const rest = networkList.filter(
    (a) => !exact.includes(a) && (a.name.toLowerCase().includes(s) || a.city.toLowerCase().includes(s) || a.country.toLowerCase() === s),
  );
  return [...exact, ...rest.sort((a, b) => b.tier - a.tier)].slice(0, limit);
}
