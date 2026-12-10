# Setup guide: from zero to two friends playing

Budget about 45–60 minutes the first time. You need a GitHub account, a free Supabase account, and (for two optional steps) Node.js 20+ on your computer.

Throughout this guide, replace:

- `YOURNAME` with your GitHub username
- `REPO` with the repository name you choose (for example `airline-tycoon`)
- `PROJECTREF` with your Supabase project reference (the part before `.supabase.co`)

Your game will live at `https://YOURNAME.github.io/REPO/`.

---

## Setup checklist

- [ ] 1. GitHub repository created
- [ ] 2. Project files uploaded
- [ ] 3. Supabase project created
- [ ] 4. `pg_cron` extension enabled
- [ ] 5. All 8 migrations run in order
- [ ] 6. Airports imported (49,362 rows)
- [ ] 7. GitHub OAuth app created and connected to Supabase
- [ ] 8. Site URL and redirect URLs set in Supabase
- [ ] 9. `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` repository variables set
- [ ] 10. GitHub Pages source = GitHub Actions, first deploy green
- [ ] 11–13. Your friend joined, you approved them, both airlines founded
- [ ] 14. Persistence verified
- [ ] 15. You know how to publish updates safely

---

## 1. Create the GitHub repository

1. On github.com, click **New repository**.
2. Name it `REPO`. Choose **Public**: GitHub Pages on a free account needs a public repository. That's fine, because the code contains no secrets and only players you approve can enter a world.
3. Don't add a README (this project already has one). Click **Create repository**.

## 2. Upload the project files

The easiest options:

- **GitHub Desktop:** File → Clone repository → your new repo. Copy every file from this project folder into the cloned folder (including the hidden `.github` folder and `.gitignore`). Commit "Initial game", then **Push origin**.
- **Command line:**
  ```bash
  cd path/to/this/project
  git init -b main
  git add .
  git commit -m "Initial game"
  git remote add origin https://github.com/YOURNAME/REPO.git
  git push -u origin main
  ```

Make sure the branch is called `main`. The first push will run the deploy workflow, which will warn about missing variables. That's expected; you'll fix it in step 9.

## 3. Create a Supabase project

1. Go to supabase.com → **New project**. Pick any name, set a strong database password (store it in a password manager), and choose the region closest to you and your friend.
2. Wait until the project finishes provisioning.

> **Free plan note:** Supabase pauses free projects after about a week of low activity. Playing regularly keeps it awake. If it does pause, open the dashboard and click **Resume project**: all data is kept. A paid plan is never paused.

## 4. Configure the database

1. Dashboard → **Database → Extensions**. Search for **pg_cron** and enable it. This runs the game world every minute even when nobody is online.
   (`pg_trgm` and `pgcrypto` are enabled automatically by the migrations.)

## 5. Run the SQL migrations

Run the files in `supabase/migrations/` **in filename order**. Each is safe to run more than once.

**Option A (no tools needed):** Dashboard → **SQL Editor** → **New query**. For each file, open it on your computer, paste its entire contents, and click **Run**:

1. `20261209000100_schema.sql`
2. `20261209000200_security.sql`
3. `20261209000300_engine.sql`
4. `20261209000400_processor.sql`
5. `20261209000500_actions.sql`
6. `20261209000550_reports.sql`
7. `20261209000600_aircraft_seed.sql`
8. `20261209000700_grants_realtime_cron.sql`

Every file should finish with "Success". The last file prints a notice if `pg_cron` is missing; go back to step 4 and run it again.

**Option B (Supabase CLI):**
```bash
npx supabase login
npx supabase link --project-ref PROJECTREF
npx supabase db push
```

Check it worked: run `select count(*) from aircraft_models;` in the SQL editor. You should get **82**.

## 6. Import the normalized airport data

The merged airport table (`data/processed/airports.csv`, 49,362 airports) has to be loaded once. Choose one method.

**Option A: Node script (recommended).** Get your **secret key**: Dashboard → Project Settings → **API Keys** → *Secret keys* (`sb_secret_…`). On older projects, use the legacy `service_role` key instead. Then run on your own computer:
```bash
npm install
SUPABASE_URL=https://PROJECTREF.supabase.co SUPABASE_SECRET_KEY=sb_secret_xxx npm run import:airports
```
(On Windows PowerShell: `$env:SUPABASE_URL="..."; $env:SUPABASE_SECRET_KEY="..."; npm run import:airports`)

The secret key bypasses all security. Use it only in your own terminal, and never paste it into GitHub, a VITE_ variable, or a chat.

**Option B: psql.** Dashboard → **Connect** → copy the *session pooler* connection string, then:
```bash
psql "postgresql://postgres.PROJECTREF:PASSWORD@...pooler.supabase.com:5432/postgres" \
  -c "\copy public.airports from 'data/processed/airports.csv' with (format csv, header true)"
```

**Option C: Dashboard.** Table Editor → `airports` → Insert → *Import data from CSV* → choose `data/processed/airports.csv`.

Check it worked: `select count(*) from airports;` should return **49362**.

## 7. Configure GitHub OAuth

1. On GitHub: your avatar → **Settings → Developer settings → OAuth Apps → New OAuth App**.
   - Application name: `Global Airline Tycoon`
   - Homepage URL: `https://YOURNAME.github.io/REPO/`
   - **Authorization callback URL:** `https://PROJECTREF.supabase.co/auth/v1/callback`
2. Click **Register application**, then **Generate a new client secret**. Copy the Client ID and Client secret.
3. In Supabase: **Authentication → Sign In / Providers → GitHub**. Enable it, paste the Client ID and Client secret, and save.

## 8. Set the authentication callback URLs

Supabase → **Authentication → URL Configuration**:

- **Site URL:** `https://YOURNAME.github.io/REPO/`
- **Redirect URLs:** add `https://YOURNAME.github.io/REPO/` and, for local development, `http://localhost:5173/`

## 9. Configure the frontend environment variables

Supabase → Project Settings → **API Keys**: copy the **Publishable key** (`sb_publishable_…`; on older projects, the legacy `anon` key). Under Project Settings → Data API, copy the **Project URL** (`https://PROJECTREF.supabase.co`).

GitHub repository → **Settings → Secrets and variables → Actions → Variables tab** → *New repository variable*:

| Name | Value |
|---|---|
| `VITE_SUPABASE_URL` | `https://PROJECTREF.supabase.co` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` |

Use **Variables**, not Secrets. These two values are public by design and end up inside the website anyway. Never add the secret key here.

## 10. Deploy with GitHub Pages

1. Repository → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Repository → **Actions** → *Test and deploy to GitHub Pages* → **Run workflow** (or push any commit).
3. When it turns green, open `https://YOURNAME.github.io/REPO/`. You should see **Sign in with GitHub**.

## 11. Invite your friend

1. Sign in, then on the lobby click **Create world**. Name it and keep the defaults (12× speed, 48-hour offline operations, competitive).
2. Your world shows an 8-character **invite code**. Send the code and the site URL to your friend.
3. Your friend signs in with *their own* GitHub account, pastes the code into **Join with an invite code**, and clicks **Request to join**.

## 12. Create your shared world

1. In the lobby (or later under **Multiplayer**), you'll see your friend's join request. Click **Approve**. Nobody can enter without your approval.
2. Each of you clicks **Found airline**: choose a name, a 2–3 character code, colours, a starter fleet and a headquarters airport (tier 1–4).

## 13. Verify that both accounts work

- Both of you can see both airlines under **Multiplayer → Rankings** and each other's aircraft on the **World Map**.
- Each of you sees only your own cash and ledger under **Finance**.
- Each of you dispatches a flight from **Dispatch**. The other player sees the aircraft move on their map within a few seconds.

## 14. Verify that progress persists

1. Dispatch a flight that takes a few real minutes.
2. Close the browser completely. Wait until the flight should have landed.
3. Open the game from another device or browser. The flight is complete, revenue appears once in the ledger, and the aircraft is at the destination.
4. In the Supabase SQL editor, `select * from simulation_events order by id desc limit 5;` shows `cron` entries every minute (pg_cron is working).

## 15. Publish future updates without deleting saved progress

- **Code changes:** push to `main`. The workflow rebuilds only the website and never touches the database.
- **Database changes:** add a *new* file in `supabase/migrations/` with a later timestamp, written additively (`add column if not exists`, `create or replace function`, …). Run it in the SQL editor or with `npx supabase db push`. Never edit or re-order an old migration, and never drop tables with player data.
- **Before any risky change:** download a world backup (Settings → Backups) and/or run `scripts/backup-db.sh`. See [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).
- **Optional local development:** copy `.env.example` to `.env.local`, fill in the two public values, and run `npm install && npm run dev`. Use a *separate* Supabase project for experiments so your real world stays untouched. That's the development/production separation.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| Site says "Configuration needed" | Repository variables from step 9 are missing or misspelled. Re-run the deploy workflow after adding them. |
| Site is blank or shows 404 | Pages source must be **GitHub Actions** (step 10). Open the site with the trailing slash: `/REPO/`. |
| GitHub sign-in returns to the wrong page, or "redirect URL not allowed" | Site URL and Redirect URLs (step 8) must exactly match `https://YOURNAME.github.io/REPO/`, including the trailing slash. |
| "Unsupported provider" or "provider is not enabled" | Enable GitHub under Authentication → Providers (step 7). |
| Lobby error "function create_world does not exist" | Migrations not run, or run out of order. Run all 8 files in order (they are re-runnable). |
| Map shows no airports or the create-airline list is empty | The static map data is bundled with the site. Hard-refresh. If headquarters creation fails with "invalid_headquarters", the airports table isn't imported yet (step 6). |
| Flights only complete when someone opens the game | `pg_cron` isn't enabled. Enable it (step 4) and re-run migration 8. |
| "permission denied for function …" in the browser console | Migration 8 (grants) wasn't run after the others. Run it again. |
| Friend can't see anything after joining | You still need to approve them (Lobby or Multiplayer page). |
| Project unreachable after a quiet week | The free Supabase project was paused. Dashboard → Resume project. No data is lost. |
| Deploy workflow fails at "Install dependencies" | Retry the run. If it persists, run `npm install` locally, commit `package-lock.json`, and push. |
