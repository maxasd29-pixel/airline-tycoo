/**
 * Shared world clock. The browser NEVER uses its own clock for game logic: it
 * measures the offset between the server's time (returned by sync_world) and its
 * local monotonic clock, and only uses that to animate between server syncs.
 * Changing the computer's clock therefore cannot accelerate anything: all money,
 * arrivals and completions are decided by the database's now().
 */
export interface ClockAnchor {
  serverNowMs: number;      // server time at sync
  perfAtSync: number;       // performance.now() when the sync response arrived
  realEpochMs: number;      // world real_epoch
  gameEpochMs: number;      // world game_epoch
  simSpeed: number;
}

export function makeAnchor(sync: { server_now: string; real_epoch: string; game_epoch: string; sim_speed: number }, perfNow: number): ClockAnchor {
  return {
    serverNowMs: Date.parse(sync.server_now),
    perfAtSync: perfNow,
    realEpochMs: Date.parse(sync.real_epoch),
    gameEpochMs: Date.parse(sync.game_epoch),
    simSpeed: Number(sync.sim_speed),
  };
}

/** Best estimate of the server's current time, driven by the monotonic clock. */
export function serverNow(a: ClockAnchor, perfNow: number): number {
  return a.serverNowMs + (perfNow - a.perfAtSync);
}

export function gameTimeAt(a: ClockAnchor, realMs: number): number {
  return a.gameEpochMs + (realMs - a.realEpochMs) * a.simSpeed;
}

/** Progress (0..1) of a flight given server-authoritative timestamps. */
export function flightProgress(departMs: number, arriveMs: number, nowMs: number): number {
  if (arriveMs <= departMs) return 1;
  return Math.min(1, Math.max(0, (nowMs - departMs) / (arriveMs - departMs)));
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m.toString().padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${sec.toString().padStart(2, '0')}s`;
  return `${sec}s`;
}
