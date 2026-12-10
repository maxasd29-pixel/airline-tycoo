/**
 * Original, parametric aircraft silhouettes (no external images, no copied art).
 * Each silhouette family gets a distinct top-down map icon and side profile.
 */
import type { CSSProperties } from 'react';

interface Engine { x: number; y: number; w: number; l: number }
interface Shape {
  len: number;       // fuselage length (of 100)
  fw: number;        // fuselage width
  wingY: number;     // wing root leading edge (from nose)
  span: number;      // half span
  chord: number;     // root chord
  sweep: number;     // tip leading-edge offset
  taper: number;     // tip chord ratio
  tailSpan: number;
  tailSweep: number;
  engines: Engine[];
  prop?: boolean;
  hump?: boolean;
  high?: boolean;     // high wing (side view)
  tTail?: boolean;
  rear?: boolean;     // rear-mounted engines (side view)
  tailEngine?: boolean;
}

const S: Record<string, Shape> = {
  single_highwing: { len: 62, fw: 7, wingY: 22, span: 38, chord: 9, sweep: 0, taper: 0.9, tailSpan: 13, tailSweep: 3, engines: [], prop: true, high: true },
  utility_single: { len: 74, fw: 8, wingY: 24, span: 40, chord: 10, sweep: 1, taper: 0.7, tailSpan: 14, tailSweep: 4, engines: [], prop: true, high: true },
  twin_piston_highwing: { len: 64, fw: 8, wingY: 20, span: 40, chord: 10, sweep: 0, taper: 1, tailSpan: 14, tailSweep: 2, engines: [{ x: 13, y: 16, w: 4, l: 12 }], high: true },
  twin_turboprop_highwing: { len: 74, fw: 8, wingY: 24, span: 42, chord: 9, sweep: 0, taper: 1, tailSpan: 16, tailSweep: 3, engines: [{ x: 13, y: 19, w: 4, l: 14 }], high: true },
  twin_turboprop_small: { len: 70, fw: 8, wingY: 28, span: 36, chord: 11, sweep: 3, taper: 0.55, tailSpan: 14, tailSweep: 6, engines: [{ x: 11, y: 22, w: 4.5, l: 15 }], tTail: true },
  regional_turboprop: { len: 86, fw: 9, wingY: 30, span: 44, chord: 9, sweep: 1, taper: 0.6, tailSpan: 15, tailSweep: 6, engines: [{ x: 12, y: 24, w: 5, l: 16 }], high: true, tTail: true },
  regional_jet: { len: 88, fw: 8, wingY: 40, span: 34, chord: 13, sweep: 14, taper: 0.35, tailSpan: 14, tailSweep: 9, engines: [{ x: 8, y: 66, w: 5, l: 13 }], tTail: true, rear: true },
  regional_jet_wing: { len: 86, fw: 9, wingY: 36, span: 38, chord: 14, sweep: 14, taper: 0.3, tailSpan: 16, tailSweep: 10, engines: [{ x: 12, y: 37, w: 5, l: 12 }] },
  narrowbody: { len: 92, fw: 10, wingY: 36, span: 44, chord: 16, sweep: 18, taper: 0.3, tailSpan: 18, tailSweep: 11, engines: [{ x: 15, y: 36, w: 6, l: 13 }] },
  narrowbody_ttail: { len: 94, fw: 9, wingY: 42, span: 40, chord: 15, sweep: 18, taper: 0.3, tailSpan: 15, tailSweep: 11, engines: [{ x: 8, y: 72, w: 5, l: 14 }], tTail: true, rear: true },
  widebody_twin: { len: 94, fw: 14, wingY: 32, span: 48, chord: 22, sweep: 24, taper: 0.25, tailSpan: 22, tailSweep: 14, engines: [{ x: 18, y: 32, w: 8, l: 15 }] },
  widebody_quad: { len: 96, fw: 13, wingY: 32, span: 48, chord: 22, sweep: 24, taper: 0.25, tailSpan: 21, tailSweep: 14, engines: [{ x: 16, y: 33, w: 6, l: 13 }, { x: 31, y: 43, w: 6, l: 12 }] },
  jumbo: { len: 96, fw: 15, wingY: 34, span: 49, chord: 24, sweep: 25, taper: 0.25, tailSpan: 22, tailSweep: 14, engines: [{ x: 17, y: 35, w: 7, l: 14 }, { x: 32, y: 45, w: 7, l: 13 }], hump: true },
  a380: { len: 94, fw: 17, wingY: 30, span: 50, chord: 30, sweep: 24, taper: 0.28, tailSpan: 24, tailSweep: 15, engines: [{ x: 18, y: 32, w: 7, l: 14 }, { x: 33, y: 42, w: 7, l: 13 }] },
  trijet: { len: 96, fw: 13, wingY: 34, span: 46, chord: 21, sweep: 24, taper: 0.25, tailSpan: 20, tailSweep: 14, engines: [{ x: 17, y: 34, w: 7, l: 14 }], tailEngine: true },
};

export const SILHOUETTES = Object.keys(S);

function shape(name: string): Shape {
  return S[name] ?? S.narrowbody;
}

/** Top-down silhouette path data in a 100x100 box, nose pointing up. */
export function topViewSvg(name: string, fill = '#fff', stroke = 'none'): string {
  const s = shape(name);
  const x0 = 50;
  const nose = (100 - s.len) / 2;
  const tail = nose + s.len;
  const hw = s.fw / 2;
  const wy = nose + s.wingY;
  const tipLe = wy + s.sweep;
  const tipTe = tipLe + s.chord * s.taper;
  const wing = (dir: number) =>
    `M${x0 + dir * hw},${wy} L${x0 + dir * s.span},${tipLe} L${x0 + dir * s.span},${tipTe} L${x0 + dir * hw},${wy + s.chord} Z`;
  const ty = tail - 10;
  const tailPoly = (dir: number) =>
    `M${x0 + dir * hw * 0.6},${ty} L${x0 + dir * s.tailSpan},${ty + s.tailSweep * 0.6} L${x0 + dir * s.tailSpan},${ty + s.tailSweep * 0.6 + 4} L${x0 + dir * hw * 0.6},${ty + 7} Z`;
  const fus = `M${x0},${nose} C${x0 + hw * 1.1},${nose + 2} ${x0 + hw},${nose + 8} ${x0 + hw},${nose + 12} L${x0 + hw},${tail - 12} L${x0 + hw * 0.3},${tail} L${x0 - hw * 0.3},${tail} L${x0 - hw},${tail - 12} L${x0 - hw},${nose + 12} C${x0 - hw},${nose + 8} ${x0 - hw * 1.1},${nose + 2} ${x0},${nose} Z`;
  const engines = s.engines
    .flatMap((e) => [1, -1].map((d) => `<rect x="${x0 + d * e.x - e.w / 2}" y="${nose + e.y - e.l / 3}" width="${e.w}" height="${e.l}" rx="${e.w / 2}"/>`))
    .join('');
  const hump = s.hump ? `<ellipse cx="${x0}" cy="${nose + 14}" rx="${hw * 1.05}" ry="10"/>` : '';
  const tailEngine = s.tailEngine ? `<rect x="${x0 - 3}" y="${tail - 16}" width="6" height="12" rx="3"/>` : '';
  const prop = s.prop ? `<rect x="${x0 - 9}" y="${nose - 1.5}" width="18" height="2.2" rx="1"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g fill="${fill}" stroke="${stroke}" stroke-width="1.2" stroke-linejoin="round"><path d="${wing(1)} ${wing(-1)} ${tailPoly(1)} ${tailPoly(-1)}"/><path d="${fus}"/>${engines}${hump}${tailEngine}${prop}</g></svg>`;
}

/** Side profile in a 200x64 box, nose to the right. */
export function sideViewSvg(name: string, body = '#e2e8f0', accent = '#38bdf8', registration = ''): string {
  const s = shape(name);
  const L = 20 + s.len * 1.7;
  const x0 = 100 - L / 2;
  const x1 = x0 + L;
  const h = Math.max(9, s.fw * 1.25);
  const yc = 36;
  const top = yc - h / 2;
  const bot = yc + h / 2;
  const finH = 12 + s.fw * 0.9;
  const fus = `M${x1},${yc + 1} C${x1 - 2},${top} ${x1 - 12},${top} ${x1 - 18},${top} L${x0 + 18},${top} L${x0 + 2},${top - 2} L${x0},${top} L${x0 + 8},${bot - 2} L${x1 - 14},${bot} C${x1 - 4},${bot} ${x1},${yc + 3} ${x1},${yc + 1} Z`;
  const fin = `M${x0 + 4},${top} L${x0 + 2},${top - finH} L${x0 + 12},${top - finH} L${x0 + 26},${top} Z`;
  const tplane = s.tTail
    ? `<rect x="${x0}" y="${top - finH - 1}" width="16" height="3" rx="1.5" fill="${accent}"/>`
    : `<rect x="${x0 + 2}" y="${yc - 2}" width="16" height="3" rx="1.5" fill="${body}"/>`;
  const wingY = s.high ? top + 1 : bot - 3;
  const wingX = x0 + (s.wingY / s.len) * L;
  const wing = `<path d="M${wingX},${wingY} L${wingX + 22},${wingY} L${wingX + 8},${wingY + 3} Z" fill="${body}" opacity="0.8"/>`;
  const eng = s.rear || s.tailEngine
    ? `<rect x="${x0 + 18}" y="${top - 3}" width="${16 + s.fw * 0.4}" height="${6 + s.fw * 0.2}" rx="3" fill="${body}" stroke="#64748b" stroke-width="0.6"/>`
    : s.engines.length
      ? `<rect x="${wingX + 2}" y="${s.high ? top - 1 : bot - 1}" width="${12 + s.fw * 0.5}" height="${5 + s.fw * 0.25}" rx="2.5" fill="${body}" stroke="#64748b" stroke-width="0.6"/>`
      : '';
  const windows = Array.from({ length: Math.max(3, Math.floor((L - 50) / 6)) }, (_, i) => `<rect x="${x0 + 30 + i * 6}" y="${yc - 3}" width="2.6" height="2.6" rx="1" fill="#0f172a" opacity="0.75"/>`).join('');
  const upper = name === 'a380' ? Array.from({ length: Math.max(3, Math.floor((L - 60) / 6)) }, (_, i) => `<rect x="${x0 + 34 + i * 6}" y="${yc - 9}" width="2.6" height="2.6" rx="1" fill="#0f172a" opacity="0.75"/>`).join('') : '';
  const hump = s.hump ? `<path d="M${x1 - 18},${top} C${x1 - 24},${top - 7} ${x1 - 52},${top - 7} ${x1 - 62},${top}" fill="${body}"/>` : '';
  const cheat = `<path d="M${x0 + 8},${bot - 2} L${x1 - 14},${bot}" stroke="${accent}" stroke-width="2.2"/>`;
  const reg = registration ? `<text x="${x0 + 34}" y="${bot - 3.5}" font-size="4.5" font-family="monospace" fill="#0f172a">${registration}</text>` : '';
  const prop = s.prop ? `<rect x="${x1 - 1}" y="${yc - 9}" width="2" height="18" rx="1" fill="#94a3b8"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 64"><path d="${fin}" fill="${accent}"/>${tplane}${hump}<path d="${fus}" fill="${body}"/>${cheat}${windows}${upper}${wing}${eng}${prop}${reg}</svg>`;
}

export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function AircraftSide({ silhouette, primary, secondary, registration, style }: {
  silhouette: string; primary?: string; secondary?: string; registration?: string; style?: CSSProperties;
}) {
  return (
    <img
      alt=""
      src={svgDataUrl(sideViewSvg(silhouette, secondary && secondary !== '#000000' ? '#e5e7eb' : '#e5e7eb', primary ?? '#38bdf8', registration))}
      style={{ width: '100%', maxWidth: 260, height: 'auto', display: 'block', ...style }}
    />
  );
}

export function AircraftTop({ silhouette, color = '#38bdf8', size = 28, rotate = 0 }: { silhouette: string; color?: string; size?: number; rotate?: number }) {
  return <img alt="" src={svgDataUrl(topViewSvg(silhouette, color))} width={size} height={size} style={{ transform: `rotate(${rotate}deg)` }} />;
}
