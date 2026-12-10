#!/usr/bin/env node
/**
 * Uploads data/processed/airports.csv into the Supabase `airports` table.
 *
 *   SUPABASE_URL=https://xxxx.supabase.co SUPABASE_SECRET_KEY=sb_secret_... node scripts/import-airports.mjs
 *   (the legacy SUPABASE_SERVICE_ROLE_KEY variable name also works)
 *
 * - Runs on YOUR computer only. The secret key bypasses row-level security: never put it
 *   in a VITE_ variable, a commit, or a GitHub Pages build.
 * - Idempotent UPSERT (by airport id): safe to re-run after updating the data; it
 *   never deletes rows, so airports referenced by player data are never removed.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dryRun = process.argv.includes('--dry-run');
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!dryRun && (!url || !key)) {
  console.error('Set SUPABASE_URL and SUPABASE_SECRET_KEY (Supabase dashboard -> Project Settings -> API Keys -> Secret keys).');
  process.exit(1);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const text = readFileSync(path.join(root, 'data/processed/airports.csv'), 'utf8');

/** RFC 4180 CSV parser (quoted fields, embedded commas/newlines/quotes). */
function parseCsv(s) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const [header, ...data] = parseCsv(text);
const INT = new Set(['id', 'ourairports_id', 'elevation_ft', 'elevation_m', 'tier', 'max_runway_class', 'longest_runway_ft']);
const FLOAT = new Set(['lat', 'lon']);
const BOOL = new Set(['scheduled_service', 'network']);
const records = data.filter((r) => r.length === header.length).map((r) => {
  const o = {};
  header.forEach((h, i) => {
    const v = r[i];
    if (v === '') o[h] = null;
    else if (INT.has(h)) o[h] = Math.round(Number(v));
    else if (FLOAT.has(h)) o[h] = Number(v);
    else if (BOOL.has(h)) o[h] = v === 'true';
    else o[h] = v;
  });
  return o;
});
if (dryRun) {
  console.log(`Parsed ${records.length.toLocaleString()} airports (dry run, nothing uploaded). Sample:`, records.find((r) => r.iata === 'CLT'));
  process.exit(0);
}
console.log(`Uploading ${records.length.toLocaleString()} airports to ${url} ...`);

const BATCH = 1000;
for (let i = 0; i < records.length; i += BATCH) {
  const chunk = records.slice(i, i + BATCH);
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${url}/rest/v1/airports?on_conflict=id`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(chunk),
    });
    if (res.ok) break;
    const msg = await res.text();
    if (attempt >= 4) {
      console.error(`Batch starting at row ${i} failed: ${res.status} ${msg}`);
      process.exit(1);
    }
    console.warn(`Retrying batch ${i} (${res.status})...`);
    await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
  process.stdout.write(`\r${Math.min(i + BATCH, records.length).toLocaleString()} / ${records.length.toLocaleString()}`);
}
console.log('\nDone. Airports are upserted; nothing was deleted.');
