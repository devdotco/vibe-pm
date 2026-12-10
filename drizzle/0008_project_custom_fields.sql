-- Project-level custom field columns for the list view.
--
-- Each task already keeps its values in tasks.custom_fields (jsonb, keyed by
-- field name); this is the project's list of which names are columns.
-- Additive and idempotent: it runs on every boot.
ALTER TABLE "project_settings" ADD COLUMN IF NOT EXISTS "custom_fields" jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Milestones: unmarking a reached milestone wrote 'pending' while new ones
-- default to 'upcoming'. One word for "not reached yet"; re-running is a no-op.
UPDATE "milestones" SET "status" = 'upcoming' WHERE "status" = 'pending';
