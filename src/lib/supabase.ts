import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
// Publishable key (sb_publishable_...) - or the legacy "anon" key on older projects.
const anonKey = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY) as string | undefined;

export const supabaseConfigured = Boolean(url && anonKey);

// The publishable/anon key is public by design. Never put a secret/service-role key in a VITE_ variable.
export const supabase: SupabaseClient = createClient(url || 'http://localhost:54321', anonKey || 'missing-anon-key', {
  auth: {
    flowType: 'pkce',           // OAuth returns ?code=... so it never collides with the #/hash router
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
  realtime: { params: { eventsPerSecond: 10 } },
});

/** Turns a Postgres/PostgREST error into a short player-facing message. */
export function friendlyError(e: unknown): string {
  const msg = (e as { message?: string })?.message ?? String(e);
  const first = msg.split('\n')[0];
  const [code, ...rest] = first.split(':');
  const nice: Record<string, string> = {
    insufficient_funds: 'Not enough cash',
    not_authenticated: 'Please sign in again',
    not_a_member_of_world: 'You are not an approved member of this world',
    not_authorized_for_airline: 'You do not have permission for this airline',
    listing_unavailable: 'Another airline bought this aircraft (or the listing expired)',
    jobs_unavailable: 'Some jobs were taken by another airline or expired - refresh the list',
    out_of_range: 'Destination is beyond the aircraft range for this load',
    company_level_too_low: 'Company level too low',
    aircraft_not_available: 'Aircraft is not available',
    destination_not_in_network: 'Open a station at the destination first',
    destination_incompatible: 'Destination airport cannot handle this aircraft',
    invalid_invite_code: 'Invite code not found',
    scheduled_routes_locked: 'Scheduled routes are not unlocked yet',
  };
  const key = code.trim();
  if (nice[key]) return rest.length ? `${nice[key]}:${rest.join(':')}` : nice[key];
  return first.replace(/_/g, ' ');
}
