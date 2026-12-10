# Backups and restoration

There are three layers of protection.

## 1. Automatic persistence

Every action is committed to PostgreSQL inside a transaction as it happens. There is no separate "save" step that could be skipped.

## 2. World backups (JSON, per world)

- **Export:** the world owner opens **Settings → Backups → Download world backup**. The file contains every row belonging to that world: members' profiles, settings, airlines, finances, the full ledger, aircraft and their history, flights, jobs, routes, loans, leases, activity, achievements and daily stats.
- **Restore:** in the Supabase **SQL Editor** (which runs as the database owner), run:
  ```sql
  select game.restore_world($json$ <paste the entire file contents here> $json$::jsonb);
  ```
  It returns the number of rows restored per table.

**Safety rules built into restore:**

- It refuses to run if a world with the same id already exists, so it can never overwrite a live world. To roll back a world, delete or archive it first (`delete from public.worlds where id = '…';` removes only that world's data), then restore.
- It restores into the same ids, so player accounts keep working in the same Supabase project. To restore into a brand-new project, players must sign in once first. Profiles are restored too, but sign-in accounts live in Supabase Auth.
- Identity sequences are advanced past the restored ids.

The automated test suite exports a world, deletes it, restores it, then checks that the ledger and flight counts match, that cash reconciles, and that the restored world is playable.

## 3. Administrative database backups (everything)

- **Supabase:** paid plans keep daily backups automatically (Dashboard → Database → Backups). The free plan has no automatic backups, so use the script below.
- **Script:** `scripts/backup-db.sh` runs `pg_dump` for the `public` and `game` schemas into `backups/` (that folder is git-ignored):
  ```bash
  export SUPABASE_DB_URL='postgresql://postgres.PROJECTREF:PASSWORD@...pooler.supabase.com:5432/postgres'
  bash scripts/backup-db.sh
  ```
- **Restore into an empty project:** run `pg_restore --no-owner --no-privileges -d "$TARGET_DB_URL" backups/gat-<stamp>.dump`. Then re-run migration `20261209000700_grants_realtime_cron.sql` to re-apply grants, Realtime publication and the cron job.

Keep backup files private: they contain every player's data.

## Schema versioning and safe upgrades

- Migrations are timestamped, applied in order, and written to be re-runnable: `create … if not exists`, `create or replace function`, idempotent policies, and UPSERT seeds. Applied versions are recorded in `public.schema_migrations_app`.
- New features must ship as **new** migration files using additive changes. Never edit an applied migration, never drop tables or columns that hold player data, and never add a "reset" or "seed demo data" step.
- The GitHub Pages workflow has no database credentials, so deploying code can't change or erase data.
- Use a second Supabase project for development, so the production world never sees experimental migrations.
