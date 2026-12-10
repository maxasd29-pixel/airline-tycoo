import { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl, { type GeoJSONSource, type Map as MLMap } from 'maplibre-gl';
import { useGame } from '../state/GameContext';
import { airport, airportLabel, loadAirfieldsInView, networkAirports, searchLocal } from '../lib/airports';
import { greatCirclePath, bearing, interpolate } from '../engine/geo';
import { flightProgress, formatDuration } from '../engine/clock';
import { tierConst } from '../engine/constants';
import { model, modelName } from '../lib/models';
import { kg, money } from '../lib/format';
import { navigate } from '../lib/router';
import { SILHOUETTES, svgDataUrl, topViewSvg } from '../components/AircraftArt';
import AirportPanel from '../components/AirportPanel';
import { Card } from '../components/ui';
import { supabase } from '../lib/supabase';

type Layer = 'airports' | 'airfields' | 'routes' | 'flights' | 'paxheat' | 'cargoheat' | 'competition';
const LAYER_LABEL: Record<Layer, string> = {
  airports: 'Airports',
  airfields: 'Small airfields (zoom in)',
  routes: 'Scheduled routes',
  flights: 'Aircraft & flight paths',
  paxheat: 'Passenger demand heatmap (simulated)',
  cargoheat: 'Cargo demand heatmap (simulated)',
  competition: 'Competition overlay',
};

/**
 * Background map: OpenFreeMap (free, no API key, no registration).
 * Dark theme uses the "dark" style, light theme uses "positron".
 */
function baseStyleUrl(): string {
  const light = document.documentElement.dataset.theme === 'light';
  return `https://tiles.openfreemap.org/styles/${light ? 'positron' : 'dark'}`;
}

const MAP_ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> · Airports: OurAirports-derived data + supplied commercial list';

const empty = { type: 'FeatureCollection', features: [] } as GeoJSON.FeatureCollection;
const TIER_COLOR = ['#64748b', '#64748b', '#94a3b8', '#7dd3fc', '#38bdf8', '#a78bfa', '#f472b6'];

export default function WorldMap() {
  const g = useGame();
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [layers, setLayers] = useState<Record<Layer, boolean>>({ airports: true, airfields: false, routes: true, flights: true, paxheat: false, cargoheat: false, competition: false });
  const [selAirport, setSelAirport] = useState<number | null>(null);
  const [selAircraft, setSelAircraft] = useState<string | null>(null);
  const [selRoute, setSelRoute] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const gRef = useRef(g);
  gRef.current = g;

  // ---------- map creation (once)
  useEffect(() => {
    if (!el.current) return;
    const home = airport(g.airline?.hq_airport_id);
    const map = new maplibregl.Map({
      container: el.current,
      style: baseStyleUrl(),
      center: home ? [home.lon, home.lat] : [0, 25],
      zoom: home ? 4.2 : 1.6,
      attributionControl: { compact: true, customAttribution: MAP_ATTRIBUTION },
      renderWorldCopies: true,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'bottom-right');
    map.on('load', () => {
      map.addSource('airports', { type: 'geojson', data: empty, cluster: true, clusterMaxZoom: 4, clusterRadius: 36 });
      map.addSource('airports-raw', { type: 'geojson', data: empty });
      map.addSource('airfields', { type: 'geojson', data: empty });
      map.addSource('my-airports', { type: 'geojson', data: empty });
      map.addSource('routes', { type: 'geojson', data: empty });
      map.addSource('paths', { type: 'geojson', data: empty });
      map.addSource('planes', { type: 'geojson', data: empty });

      map.addLayer({ id: 'paxheat', type: 'heatmap', source: 'airports-raw', layout: { visibility: 'none' },
        paint: { 'heatmap-weight': ['get', 'dw'], 'heatmap-intensity': 0.02, 'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 1, 12, 6, 40], 'heatmap-opacity': 0.65 } });
      map.addLayer({ id: 'cargoheat', type: 'heatmap', source: 'airports-raw', layout: { visibility: 'none' },
        paint: { 'heatmap-weight': ['get', 'cw'], 'heatmap-intensity': 0.02, 'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 1, 12, 6, 40], 'heatmap-opacity': 0.65,
          'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(0,0,0,0)', 0.3, '#854d0e', 0.6, '#f59e0b', 1, '#fde68a'] } });
      map.addLayer({ id: 'routes', type: 'line', source: 'routes', layout: { 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': ['case', ['get', 'mine'], 2.4, 1.4], 'line-opacity': ['case', ['get', 'active'], 0.85, 0.35],
          'line-dasharray': [2, 1] } });
      map.addLayer({ id: 'paths', type: 'line', source: 'paths', paint: { 'line-color': ['get', 'color'], 'line-width': 1, 'line-opacity': 0.45 } });
      map.addLayer({ id: 'airfields', type: 'circle', source: 'airfields', minzoom: 5.5, layout: { visibility: 'none' },
        paint: { 'circle-radius': 2.5, 'circle-color': ['case', ['get', 'mine'], ['get', 'color'], '#64748b'], 'circle-opacity': 0.8 } });
      map.addLayer({ id: 'ap-clusters', type: 'circle', source: 'airports', filter: ['has', 'point_count'],
        paint: { 'circle-color': '#1e3a5f', 'circle-stroke-color': '#38bdf8', 'circle-stroke-width': 1, 'circle-radius': ['step', ['get', 'point_count'], 11, 30, 15, 150, 20] } });
      map.addLayer({ id: 'ap-cluster-count', type: 'symbol', source: 'airports', filter: ['has', 'point_count'],
        layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-size': 11, 'text-font': ['Noto Sans Regular'] }, paint: { 'text-color': '#e2e8f0' } });
      map.addLayer({ id: 'competition', type: 'circle', source: 'airports', filter: ['all', ['!', ['has', 'point_count']], ['>', ['get', 'comp'], 0]], layout: { visibility: 'none' },
        paint: { 'circle-radius': ['+', 8, ['*', 4, ['get', 'comp']]], 'circle-color': ['step', ['get', 'comp'], '#22c55e', 2, '#f59e0b', 3, '#ef4444'], 'circle-opacity': 0.25 } });
      map.addLayer({ id: 'ap-points', type: 'circle', source: 'airports', filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 2, ['+', 1.5, ['*', 0.6, ['get', 'tier']]], 7, ['+', 3, ['*', 1.4, ['get', 'tier']]]],
          'circle-color': ['case', ['get', 'mine'], ['get', 'mycolor'], ['get', 'tcolor']],
          'circle-stroke-color': ['case', ['get', 'hq'], '#ffffff', 'rgba(0,0,0,0.5)'], 'circle-stroke-width': ['case', ['get', 'hq'], 2.5, 0.8],
        } });
      map.addLayer({ id: 'ap-labels', type: 'symbol', source: 'airports', filter: ['!', ['has', 'point_count']],
        layout: { 'text-field': ['get', 'code'], 'text-size': 10, 'text-offset': [0, 1.1], 'text-font': ['Noto Sans Regular'], 'text-optional': true,
          'symbol-sort-key': ['-', 0, ['get', 'tier']] },
        minzoom: 4, paint: { 'text-color': '#cbd5e1', 'text-halo-color': '#0b1220', 'text-halo-width': 1.2 } });
      // Your unlocked airports: never clustered, always labelled, with a glow in your airline colour
      map.addLayer({ id: 'my-ap-glow', type: 'circle', source: 'my-airports',
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 9, 7, 18], 'circle-color': ['get', 'color'], 'circle-opacity': 0.28, 'circle-blur': 0.6 } });
      map.addLayer({ id: 'my-ap-points', type: 'circle', source: 'my-airports',
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 1, 4.5, 7, 8], 'circle-color': ['get', 'color'],
          'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['case', ['get', 'hq'], 3, 1.5] } });
      map.addLayer({ id: 'my-ap-labels', type: 'symbol', source: 'my-airports',
        layout: { 'text-field': ['case', ['get', 'hq'], ['concat', '★ ', ['get', 'code']], ['get', 'code']], 'text-size': 12,
          'text-offset': [0, 1.3], 'text-font': ['Noto Sans Regular'], 'text-allow-overlap': true },
        paint: { 'text-color': '#ffffff', 'text-halo-color': ['get', 'color'], 'text-halo-width': 1.6 } });
      map.addLayer({ id: 'planes', type: 'symbol', source: 'planes',
        layout: { 'icon-image': ['get', 'icon'], 'icon-size': ['interpolate', ['linear'], ['zoom'], 1, ['*', 0.28, ['get', 'scale']], 8, ['*', 0.6, ['get', 'scale']]],
          'icon-rotate': ['get', 'bearing'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
        paint: { 'icon-color': ['get', 'color'], 'icon-halo-color': '#020617', 'icon-halo-width': 1.5 } });

      // Aircraft icons: rasterize the original SVG silhouettes once (SDF so they take airline colours)
      for (const s of SILHOUETTES) {
        const img = new Image(96, 96);
        img.onload = () => !map.hasImage(`sil-${s}`) && map.addImage(`sil-${s}`, img, { sdf: true, pixelRatio: 2 });
        img.src = svgDataUrl(topViewSvg(s, '#ffffff'));
      }

      map.on('click', 'ap-clusters', async (e) => {
        const f = e.features?.[0];
        if (!f) return;
        const z = await (map.getSource('airports') as GeoJSONSource).getClusterExpansionZoom(f.properties!.cluster_id);
        map.easeTo({ center: (f.geometry as any).coordinates, zoom: z + 0.5 });
      });
      const pick = (id: number) => { setSelAircraft(null); setSelRoute(null); setSelAirport(id); };
      map.on('click', 'ap-points', (e) => e.features?.[0] && pick(Number(e.features[0].properties!.id)));
      map.on('click', 'airfields', (e) => e.features?.[0] && pick(Number(e.features[0].properties!.id)));
      map.on('click', 'my-ap-points', (e) => e.features?.[0] && pick(Number(e.features[0].properties!.id)));
      map.on('click', 'planes', (e) => { const f = e.features?.[0]; if (f) { setSelAirport(null); setSelRoute(null); setSelAircraft(String(f.properties!.aircraft)); } });
      map.on('click', 'routes', (e) => { const f = e.features?.[0]; if (f) { setSelAirport(null); setSelAircraft(null); setSelRoute(String(f.properties!.route)); } });
      for (const l of ['ap-points', 'ap-clusters', 'planes', 'routes', 'airfields', 'my-ap-points']) {
        map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer'));
        map.on('mouseleave', l, () => (map.getCanvas().style.cursor = ''));
      }
      setLoaded(true);
    });
    return () => {
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- airports (static + access state)
  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || !map) return;
    const compCount = new Map<number, number>();
    g.access.forEach((x) => compCount.set(Number(x.airport_id), (compCount.get(Number(x.airport_id)) ?? 0) + 1));
    const color = g.airline?.color_primary ?? '#38bdf8';
    const list = networkAirports();
    const extra = [...g.myAccess].map((id) => airport(id)).filter((a) => a && !a.network);
    const feats = [...list, ...(extra as any[])].map((a) => ({
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [a.lon, a.lat] },
      properties: { id: a.id, code: a.iata ?? a.icao ?? '', tier: a.tier, mine: g.myAccess.has(a.id), mycolor: color, tcolor: TIER_COLOR[a.tier],
        hq: a.id === g.airline?.hq_airport_id, comp: compCount.get(a.id) ?? 0, dw: tierConst.demandWeight(a.tier), cw: tierConst.demandWeight(a.tier) * (a.tier >= 4 ? 1.5 : 0.6) },
    }));
    const others = { type: 'FeatureCollection', features: feats.filter((f) => !f.properties.mine) } as GeoJSON.FeatureCollection;
    const mine = feats.filter((f) => f.properties.mine).map((f) => ({ ...f, properties: { ...f.properties, color } }));
    (map.getSource('airports') as GeoJSONSource).setData(others);
    (map.getSource('airports-raw') as GeoJSONSource).setData({ type: 'FeatureCollection', features: feats } as GeoJSON.FeatureCollection);
    (map.getSource('my-airports') as GeoJSONSource).setData({ type: 'FeatureCollection', features: mine } as GeoJSON.FeatureCollection);
  }, [loaded, g.access, g.myAccess, g.airline]);

  // ---------- routes (all airlines - public information)
  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || !map) return;
    const feats = g.routes.flatMap((r) => {
      const o = airport(r.origin_id), d = airport(r.dest_id);
      if (!o || !d) return [];
      const al = g.airlineById(r.airline_id);
      return [{ type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates: greatCirclePath(o.lat, o.lon, d.lat, d.lon) },
        properties: { route: r.id, color: al?.color_primary ?? '#94a3b8', mine: r.airline_id === g.airlineId, active: r.status === 'active' } }];
    });
    (map.getSource('routes') as GeoJSONSource).setData({ type: 'FeatureCollection', features: feats });
  }, [loaded, g.routes, g.airlines, g.airlineId, g.access]);

  // ---------- flight paths + aircraft positions (ONE timer for every aircraft; positions computed from server timestamps)
  const flightGeo = useMemo(() => g.flights.map((f) => {
    const o = airport(f.origin_id), d = airport(f.dest_id);
    const ac = g.aircraft.find((x) => x.id === f.aircraft_id);
    const m = model(ac?.model_id);
    const al = g.airlineById(f.airline_id);
    return { f, o, d, ac, m, color: al?.color_primary ?? '#94a3b8' };
  }).filter((x) => x.o && x.d), [g.flights, g.aircraft, g.airlines]);

  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || !map) return;
    (map.getSource('paths') as GeoJSONSource).setData({ type: 'FeatureCollection', features: flightGeo.map((x) => ({
      type: 'Feature', geometry: { type: 'LineString', coordinates: greatCirclePath(x.o!.lat, x.o!.lon, x.d!.lat, x.d!.lon, 48) }, properties: { color: x.color } })) });
    const tick = () => {
      const now = gRef.current.nowMs();
      const feats = flightGeo.map((x) => {
        const p = flightProgress(Date.parse(x.f.depart_at), Date.parse(x.f.arrive_at), now);
        const [lat, lon] = interpolate(x.o!.lat, x.o!.lon, x.d!.lat, x.d!.lon, p);
        const [lat2, lon2] = interpolate(x.o!.lat, x.o!.lon, x.d!.lat, x.d!.lon, Math.min(1, p + 0.01));
        const cat = x.m?.category ?? 'narrowbody';
        const scale = cat === 'widebody' ? 1.25 : cat === 'ga' || cat === 'commuter' ? 0.75 : 1;
        return { type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [lon, lat] },
          properties: { aircraft: x.f.aircraft_id, icon: `sil-${x.m?.silhouette ?? 'narrowbody'}`, color: x.color, scale, bearing: p >= 1 ? 0 : bearing(lat, lon, lat2, lon2) } };
      });
      (map.getSource('planes') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: feats });
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [loaded, flightGeo]);

  // ---------- layer visibility
  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || !map) return;
    const vis = (id: string, on: boolean) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    ['ap-points', 'ap-labels', 'ap-clusters', 'ap-cluster-count', 'my-ap-glow', 'my-ap-points', 'my-ap-labels'].forEach((l) => vis(l, layers.airports));
    vis('airfields', layers.airfields);
    vis('routes', layers.routes);
    vis('paths', layers.flights);
    vis('planes', layers.flights);
    vis('paxheat', layers.paxheat);
    vis('cargoheat', layers.cargoheat);
    vis('competition', layers.competition);
  }, [loaded, layers]);

  // ---------- small airfields: viewport-based progressive loading
  useEffect(() => {
    const map = mapRef.current;
    if (!loaded || !map || !layers.airfields) return;
    const load = async () => {
      if (map.getZoom() < 5.5) return;
      const b = map.getBounds();
      const rows = await loadAirfieldsInView(b.getWest(), b.getSouth(), b.getEast(), b.getNorth());
      const color = gRef.current.airline?.color_primary ?? '#38bdf8';
      (map.getSource('airfields') as GeoJSONSource).setData({ type: 'FeatureCollection', features: rows.map((a) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [a.lon, a.lat] }, properties: { id: a.id, mine: gRef.current.myAccess.has(a.id), color } })) });
    };
    load();
    map.on('moveend', load);
    return () => {
      map.off('moveend', load);
    };
  }, [loaded, layers.airfields]);

  const flyTo = (lon: number, lat: number, zoom = 7) => mapRef.current?.flyTo({ center: [lon, lat], zoom });
  const results = useMemo(() => {
    const s = q.trim();
    if (s.length < 2) return [];
    const out: { label: string; go: () => void }[] = [];
    const reg = g.aircraft.filter((a) => a.registration.toLowerCase().includes(s.toLowerCase())).slice(0, 4);
    reg.forEach((a) => out.push({ label: `✈ ${a.registration} · ${modelName(a.model_id)}`, go: () => {
      const fl = g.flights.find((f) => f.aircraft_id === a.id);
      const loc = airport(fl ? fl.dest_id : a.location_airport_id);
      if (loc) flyTo(loc.lon, loc.lat, 5);
      setSelAircraft(a.id);
    } }));
    const m = s.toUpperCase().match(/^([A-Z0-9]{3,4})\s*[-–>]\s*([A-Z0-9]{3,4})$/);
    if (m) {
      const [o] = searchLocal(m[1], 1), [d] = searchLocal(m[2], 1);
      if (o && d) out.push({ label: `Route ${o.iata ?? o.icao} → ${d.iata ?? d.icao}`, go: () => navigate(`/world/${g.worldId}/routes?a=${o.id}&b=${d.id}`) });
    }
    searchLocal(s, 8).forEach((a) => out.push({ label: `${a.iata ?? a.icao} · ${a.name} · ${a.city}`, go: () => { flyTo(a.lon, a.lat); setSelAirport(a.id); } }));
    return out;
  }, [q, g.aircraft, g.flights, g.worldId]);
  const [remote, setRemote] = useState<{ id: number; label: string; lat: number; lon: number }[]>([]);
  useEffect(() => {
    const s = q.trim();
    if (s.length < 3) return setRemote([]);
    const t = window.setTimeout(async () => {
      const { data } = await supabase.rpc('search_airports', { p_query: s, p_limit: 8 });
      setRemote(((data as any[]) ?? []).filter((a) => !a.network).map((a) => ({ id: a.id, label: `${a.ident} · ${a.name} · ${a.municipality ?? ''}`, lat: a.lat, lon: a.lon })));
    }, 350);
    return () => window.clearTimeout(t);
  }, [q]);

  return (
    <div className="map-wrap">
      <div ref={el} className="map" />
      <div className="map-tools">
        <input className="map-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search airport, IATA/ICAO, city, country, registration, route (CLT-ATL)" />
        {(results.length > 0 || remote.length > 0) && (
          <div className="map-results">
            {results.map((r, i) => <button key={i} onClick={() => { r.go(); setQ(''); }}>{r.label}</button>)}
            {remote.map((r) => <button key={r.id} onClick={() => { flyTo(r.lon, r.lat, 9); setSelAirport(r.id); setQ(''); }}>{r.label} <span className="fine">airfield</span></button>)}
          </div>
        )}
        <details className="layer-box" open>
          <summary>Layers</summary>
          {(Object.keys(LAYER_LABEL) as Layer[]).map((k) => (
            <label key={k} className="check">
              <input type="checkbox" checked={layers[k]} onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })} /> {LAYER_LABEL[k]}
            </label>
          ))}
          <label className="check disabled" title="Phase 5 - not built yet"><input type="checkbox" disabled /> Weather disruptions (Phase 5)</label>
        </details>
      </div>
      <div className="map-panel">
        {selAirport != null && <AirportPanel airportId={selAirport} onClose={() => setSelAirport(null)} />}
        {selAircraft && <AircraftStatus id={selAircraft} onClose={() => setSelAircraft(null)} />}
        {selRoute && <RouteInfo id={selRoute} onClose={() => setSelRoute(null)} />}
      </div>
    </div>
  );
}

function AircraftStatus({ id, onClose }: { id: string; onClose: () => void }) {
  const g = useGame();
  const [now, setNow] = useState(g.nowMs());
  useEffect(() => {
    const t = window.setInterval(() => setNow(g.nowMs()), 1000);
    return () => window.clearInterval(t);
  }, [g]);
  const ac = g.aircraft.find((a) => a.id === id);
  if (!ac) return null;
  const m = model(ac.model_id);
  const al = g.airlineById(ac.airline_id);
  const fl = g.flights.find((f) => f.aircraft_id === id);
  const p = fl ? flightProgress(Date.parse(fl.depart_at), Date.parse(fl.arrive_at), now) : 0;
  return (
    <Card title={<>{ac.registration} <span className="muted">{m?.manufacturer} {m?.model}</span></>} actions={<button className="ghost" onClick={onClose}>x</button>}>
      <dl className="kv">
        <dt>Airline</dt><dd>{al?.name} ({al?.code})</dd>
        <dt>Status</dt><dd>{ac.status}</dd>
        {fl ? (
          <>
            <dt>Flight</dt><dd>{airportLabel(fl.origin_id)} → {airportLabel(fl.dest_id)} ({Math.round(fl.distance_km).toLocaleString()} km)</dd>
            <dt>Progress</dt><dd>{(p * 100).toFixed(0)}% · ETA {formatDuration(Date.parse(fl.arrive_at) - now)}</dd>
            <dt>Load</dt><dd>{fl.pax} passengers · {kg(fl.cargo_kg)} cargo</dd>
            <dt>Type</dt><dd>{fl.kind}</dd>
          </>
        ) : (
          <><dt>Location</dt><dd>{airportLabel(ac.location_airport_id)}</dd></>
        )}
      </dl>
      {ac.airline_id === g.airlineId && <a href={`#/world/${g.worldId}/fleet/${ac.id}`}>Open in Fleet</a>}
    </Card>
  );
}

function RouteInfo({ id, onClose }: { id: string; onClose: () => void }) {
  const g = useGame();
  const r = g.routes.find((x) => x.id === id);
  if (!r) return null;
  const al = g.airlineById(r.airline_id);
  const ac = g.aircraft.find((x) => x.id === r.aircraft_id);
  const mine = r.airline_id === g.airlineId;
  return (
    <Card title={`${airportLabel(r.origin_id)} ↔ ${airportLabel(r.dest_id)}`} actions={<button className="ghost" onClick={onClose}>x</button>}>
      <dl className="kv">
        <dt>Operator</dt><dd>{al?.name}</dd>
        <dt>Status</dt><dd>{r.status}{r.suspended_reason ? ` - ${r.suspended_reason}` : ''}</dd>
        <dt>Aircraft</dt><dd>{ac ? `${ac.registration} (${modelName(ac.model_id)})` : '-'}</dd>
        <dt>Economy fare</dt><dd>{money(r.fare_cents)}</dd>
      </dl>
      <a href={`#/world/${g.worldId}/routes?a=${r.origin_id}&b=${r.dest_id}`}>{mine ? 'Manage & analyze route' : 'Analyze this market'}</a>
    </Card>
  );
}
