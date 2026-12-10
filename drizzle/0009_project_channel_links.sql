-- project_channel_links was added to 0000_init after production's database already existed, and 0000 only
-- runs on an empty database, so prod never got it (Settings › Integrations returned 500). Idempotent.
CREATE TABLE IF NOT EXISTS "project_channel_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"project_id" uuid NOT NULL REFERENCES "public"."projects"("id") ON DELETE cascade,
	"channel_id" text NOT NULL,
	"channel_name" text NOT NULL,
	"webhook_url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "project_channel_links_unique_idx" ON "project_channel_links" USING btree ("project_id","channel_id");
