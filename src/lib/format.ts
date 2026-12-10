export function money(cents: number | null | undefined, opts: { compact?: boolean; sign?: boolean } = {}): string {
  const v = Number(cents ?? 0) / 100;
  const abs = Math.abs(v);
  let s: string;
  if (opts.compact && abs >= 1e9) s = `$${(abs / 1e9).toFixed(2)}B`;
  else if (opts.compact && abs >= 1e6) s = `$${(abs / 1e6).toFixed(2)}M`;
  else if (opts.compact && abs >= 1e4) s = `$${(abs / 1e3).toFixed(1)}k`;
  else s = `$${abs.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  if (v < 0) return `-${s}`;
  return opts.sign && v > 0 ? `+${s}` : s;
}

export function num(n: number | null | undefined, digits = 0): string {
  return Number(n ?? 0).toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

export function pct(f: number | null | undefined, digits = 0): string {
  return `${(Number(f ?? 0) * 100).toFixed(digits)}%`;
}

export function kg(n: number): string {
  return n >= 10000 ? `${(n / 1000).toFixed(1)} t` : `${Math.round(n).toLocaleString()} kg`;
}

export function gameDate(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function relTime(iso: string | number, nowMs: number): string {
  const t = typeof iso === 'number' ? iso : Date.parse(iso);
  const d = Math.round((nowMs - t) / 1000);
  if (Math.abs(d) < 5) return 'just now';
  const fmt = (x: number, u: string) => `${x}${u}`;
  const a = Math.abs(d);
  const s = a < 60 ? fmt(a, 's') : a < 3600 ? fmt(Math.round(a / 60), 'm') : a < 86400 ? fmt(Math.round(a / 3600), 'h') : fmt(Math.round(a / 86400), 'd');
  return d >= 0 ? `${s} ago` : `in ${s}`;
}

export function titleCase(s: string): string {
  return s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function uuid(): string {
  return crypto.randomUUID();
}

export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(undefined, { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}
