import { useEffect, useState, type ReactNode } from 'react';

export function Card({ title, children, actions, className = '' }: { title?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <header className="card-h">
          <h3>{title}</h3>
          <div className="row gap">{actions}</div>
        </header>
      )}
      {children}
    </section>
  );
}

export function Stat({ label, value, sub, tip, tone }: { label: string; value: ReactNode; sub?: ReactNode; tip?: string; tone?: 'good' | 'bad' }) {
  return (
    <div className="stat" title={tip}>
      <div className="stat-l">
        {label}
        {tip && <span className="tip-dot">?</span>}
      </div>
      <div className={`stat-v ${tone ?? ''}`}>{value}</div>
      {sub && <div className="stat-s">{sub}</div>}
    </div>
  );
}

export function Badge({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'good' | 'bad' | 'warn' | 'info' }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function Bar({ value, max, color }: { value: number; max: number; color?: string }) {
  const p = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="bar">
      <div style={{ width: `${p}%`, background: color }} />
    </div>
  );
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-bg" onMouseDown={onClose}>
      <div className={`modal ${wide ? 'wide' : ''}`} onMouseDown={(e) => e.stopPropagation()}>
        <header className="card-h">
          <h3>{title}</h3>
          <button className="ghost" onClick={onClose} aria-label="Close">x</button>
        </header>
        {children}
      </div>
    </div>
  );
}

/** Marks a feature that is designed but not built yet (never a fake working button). */
export function NotBuilt({ phase, children }: { phase: number; children: ReactNode }) {
  return (
    <div className="notbuilt">
      <Badge tone="warn">Phase {phase} - not built yet</Badge> <span>{children}</span>
    </div>
  );
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: string | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    fn()
      .then((d) => alive && (setData(d), setError(null)))
      .catch((e) => alive && setError(e?.message ?? String(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return { data, error, loading, reload: () => setN((x) => x + 1) };
}

export function ErrorText({ error }: { error: string | null | undefined }) {
  return error ? <div className="error">{error}</div> : null;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Emblem({ color, secondary, code, shape = 'circle', size = 36 }: { color: string; secondary?: string; code: string; shape?: string; size?: number }) {
  const bg = secondary ?? '#0f172a';
  const s = size;
  const path =
    shape === 'shield' ? `M${s / 2},2 L${s - 3},${s * 0.2} L${s - 5},${s * 0.65} L${s / 2},${s - 2} L5,${s * 0.65} L3,${s * 0.2} Z`
    : shape === 'diamond' ? `M${s / 2},2 L${s - 2},${s / 2} L${s / 2},${s - 2} L2,${s / 2} Z`
    : shape === 'square' ? `M4,4 H${s - 4} V${s - 4} H4 Z` : '';
  return (
    <svg width={s} height={s} viewBox={`0 0 ${s} ${s}`} aria-label={`${code} emblem`}>
      {path ? <path d={path} fill={bg} stroke={color} strokeWidth={2.5} /> : <circle cx={s / 2} cy={s / 2} r={s / 2 - 2} fill={bg} stroke={color} strokeWidth={2.5} />}
      <text x="50%" y="54%" dominantBaseline="middle" textAnchor="middle" fill={color} fontSize={s * (code.length > 2 ? 0.3 : 0.38)} fontWeight={800} fontFamily="system-ui">
        {code}
      </text>
    </svg>
  );
}

/** Minimal dependency-free SVG line chart. */
export function LineChart({ series, height = 180, format = (v: number) => String(Math.round(v)) }: {
  series: { name: string; color: string; points: { x: string; y: number }[] }[];
  height?: number;
  format?: (v: number) => string;
}) {
  const all = series.flatMap((s) => s.points.map((p) => p.y));
  if (!all.length) return <Empty>No data in this period yet.</Empty>;
  const xs = series[0]?.points.map((p) => p.x) ?? [];
  const min = Math.min(0, ...all);
  const max = Math.max(...all, 1);
  const W = 640;
  const H = height;
  const px = (i: number) => 64 + (i / Math.max(1, xs.length - 1)) * (W - 74);
  const py = (v: number) => H - 22 - ((v - min) / (max - min || 1)) * (H - 34);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img">
      <line x1={64} x2={W - 10} y1={py(0)} y2={py(0)} className="axis" />
      <text x={60} y={py(max) + 4} textAnchor="end" className="tick">{format(max)}</text>
      <text x={60} y={py(min) + 4} textAnchor="end" className="tick">{format(min)}</text>
      {xs.length > 1 && (
        <>
          <text x={64} y={H - 6} className="tick">{xs[0]}</text>
          <text x={W - 10} y={H - 6} textAnchor="end" className="tick">{xs[xs.length - 1]}</text>
        </>
      )}
      {series.map((s) => (
        <g key={s.name}>
          <polyline fill="none" stroke={s.color} strokeWidth={2} points={s.points.map((p, i) => `${px(i)},${py(p.y)}`).join(' ')} />
          {s.points.length === 1 && <circle cx={px(0)} cy={py(s.points[0].y)} r={3} fill={s.color} />}
        </g>
      ))}
      <g>
        {series.map((s, i) => (
          <text key={s.name} x={70 + i * 140} y={14} className="legend" fill={s.color}>■ {s.name}</text>
        ))}
      </g>
    </svg>
  );
}
