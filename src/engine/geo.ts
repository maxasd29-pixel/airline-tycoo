/** Great-circle geometry. Distances in km; angles in degrees. */

export const EARTH_RADIUS_KM = 6371.0088;
export const KM_PER_NM = 1.852;
export const KM_PER_MI = 1.609344;

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Haversine great-circle distance (same formula as game.distance_km in SQL). */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = rad(lat1);
  const p2 = rad(lat2);
  const h =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Point at fraction f (0..1) along the great circle from A to B (spherical interpolation). */
export function interpolate(lat1: number, lon1: number, lat2: number, lon2: number, f: number): [number, number] {
  const p1 = rad(lat1), l1 = rad(lon1), p2 = rad(lat2), l2 = rad(lon2);
  const d = distanceKm(lat1, lon1, lat2, lon2) / EARTH_RADIUS_KM;
  if (d < 1e-9) return [lat1, lon1];
  const a = Math.sin((1 - f) * d) / Math.sin(d);
  const b = Math.sin(f * d) / Math.sin(d);
  const x = a * Math.cos(p1) * Math.cos(l1) + b * Math.cos(p2) * Math.cos(l2);
  const y = a * Math.cos(p1) * Math.sin(l1) + b * Math.cos(p2) * Math.sin(l2);
  const z = a * Math.sin(p1) + b * Math.sin(p2);
  return [deg(Math.atan2(z, Math.sqrt(x * x + y * y))), deg(Math.atan2(y, x))];
}

/** Initial bearing from A to B in degrees (0 = north), used to rotate aircraft icons. */
export function bearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const p1 = rad(lat1), p2 = rad(lat2), dl = rad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/**
 * Great-circle polyline as [lon, lat] pairs for map rendering. Longitudes are
 * "unwrapped" so a route crossing the international date line stays continuous
 * (e.g. 179 -> 181 instead of 179 -> -179); web maps draw that correctly.
 */
export function greatCirclePath(lat1: number, lon1: number, lat2: number, lon2: number, segments?: number): [number, number][] {
  const km = distanceKm(lat1, lon1, lat2, lon2);
  const n = segments ?? Math.max(8, Math.min(128, Math.ceil(km / 100)));
  const pts: [number, number][] = [];
  let prevLon: number | null = null;
  for (let i = 0; i <= n; i++) {
    const [lat, lonRaw] = interpolate(lat1, lon1, lat2, lon2, i / n);
    let lon = lonRaw;
    if (prevLon !== null) {
      while (lon - prevLon > 180) lon -= 360;
      while (lon - prevLon < -180) lon += 360;
    }
    pts.push([lon, lat]);
    prevLon = lon;
  }
  return pts;
}

/** Normalise any longitude into [-180, 180). */
export function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

export function formatDistance(km: number, unit: 'km' | 'nm' | 'mi' = 'km'): string {
  const v = unit === 'nm' ? km / KM_PER_NM : unit === 'mi' ? km / KM_PER_MI : km;
  return `${Math.round(v).toLocaleString()} ${unit}`;
}
