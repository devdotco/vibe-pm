#!/bin/sh
set -e

echo "[startup] Running migrations..."
# 0000 is plain CREATE TABLE, not IF NOT EXISTS. Replayed on a built database
# its first statement fails and the other ~56 log "current transaction is
# aborted" on every boot, which reads as a broken deploy to anything watching
# the logs (erp-watch). Only run it on an empty database.
if [ -z "$(psql "$DATABASE_URL" -tAc "select to_regclass('public.automations')" 2>/dev/null)" ]; then
  sed 's/--> statement-breakpoint/;/g' drizzle/0000_init.sql | \
    psql "$DATABASE_URL" --single-transaction -v ON_ERROR_STOP=0 2>&1 | \
    grep -v "^psql\|already exists\|duplicate" || true
else
  echo "[startup] Schema present, skipping 0000_init."
fi
echo "[startup] Migrations done."

echo "[startup] Running incremental migrations..."
psql "$DATABASE_URL" -c "ALTER TABLE task_comments ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'app';" 2>&1 | grep -v "^psql" || true
psql "$DATABASE_URL" -f drizzle/0001_due_time_watchers_recurrence.sql 2>&1 | grep -v "^psql\|already exists\|duplicate" || true
psql "$DATABASE_URL" -f drizzle/0002_user_preferences.sql 2>&1 | grep -v "^psql\|already exists\|duplicate" || true
psql "$DATABASE_URL" -f drizzle/0003_comment_reactions.sql 2>&1 | grep -v "^psql\|already exists\|duplicate" || true
# 0004 moves the users unique constraint from (email) to (org_id, email). Without
# it the code's (org_id, email) lookup still scopes correctly, but INSERTING the
# second row — the same person in a new organization — violates the old global
# constraint and the sign-in fails outright.
psql "$DATABASE_URL" -f drizzle/0004_user_per_org.sql 2>&1 | grep -v "^psql\|already exists\|duplicate" || true
# 0005: task_attachments.storage_key (R2) and users.shell_role (admin checks).
# Every statement is IF NOT EXISTS — this runs on every boot.
psql "$DATABASE_URL" -f drizzle/0005_storage_roles.sql 2>&1 | grep -v "^psql\|already exists\|duplicate" || true
# 0006: the forms tables. Every statement is IF NOT EXISTS.
psql "$DATABASE_URL" -f drizzle/0006_forms.sql 2>&1 | grep -v "^psql\|already exists\|duplicate" || true
# 0007: indexes for the board and task panel. Every statement is IF NOT EXISTS.
psql "$DATABASE_URL" -f drizzle/0007_perf_indexes.sql 2>&1 | grep -v "^psql\|already exists\|duplicate" || true
# 0008: project_settings.custom_fields (list-view custom field columns). IF NOT EXISTS.
psql "$DATABASE_URL" -f drizzle/0008_project_custom_fields.sql 2>&1 | grep -v "^psql\|already exists\|duplicate" || true
# 0009: project_channel_links (missing in prod; 0000 never ran there). IF NOT EXISTS.
psql "$DATABASE_URL" -f drizzle/0009_project_channel_links.sql 2>&1 | grep -v "^psql\|already exists\|duplicate" || true
echo "[startup] Incremental migrations done."

echo "[startup] Starting Next.js..."
exec node server.js
