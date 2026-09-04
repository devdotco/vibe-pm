/**
 * Reconcile open/completed status between Asana and ViBe for a single project.
 * Finds tasks that are open in Asana but completed in ViBe, and reopens them.
 *
 * Run:
 *   docker exec -e ASANA_PAT=<pat> <container> node /app/db/asana-reconcile.mjs
 */

import pg from 'pg';
const { Pool } = pg;

const ASANA_PAT = process.env.ASANA_PAT;
const DB_URL = process.env.DATABASE_URL;
// SEO.co project IDs
const ASANA_PROJECT_GID = '629946997406654';
const VIBE_PROJECT_ID = '94555235-3a1f-4de0-bc37-b8fea8db9b1d';

if (!ASANA_PAT || !DB_URL) { console.error('Missing ASANA_PAT or DATABASE_URL'); process.exit(1); }

const pool = new Pool({ connectionString: DB_URL });

async function asanaGet(path, params = {}) {
  const url = new URL(`https://app.asana.com/api/1.0${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${ASANA_PAT}` } });
  if (!res.ok) throw new Error(`Asana ${res.status}: ${await res.text()}`);
  return res.json();
}

async function main() {
  // 1. Fetch all open Asana task GIDs for SEO.co
  const openGids = new Set();
  let offset = null;
  do {
    const params = { project: ASANA_PROJECT_GID, completed_since: 'now', opt_fields: 'gid', limit: '100' };
    if (offset) params.offset = offset;
    const data = await asanaGet('/tasks', params);
    for (const t of data.data ?? []) openGids.add(t.gid);
    offset = data.next_page?.offset ?? null;
  } while (offset);
  console.log(`Asana open tasks: ${openGids.size}`);

  // 2. Find ViBe tasks with those GIDs that are marked completed
  const { rows } = await pool.query(`
    SELECT id, title, custom_fields->>'asana_gid' as gid
    FROM tasks
    WHERE project_id = $1 AND deleted_at IS NULL AND status = 'completed'
      AND custom_fields->>'asana_gid' IS NOT NULL
  `, [VIBE_PROJECT_ID]);

  const toReopen = rows.filter(r => openGids.has(r.gid));
  console.log(`Tasks completed in ViBe but open in Asana: ${toReopen.length}`);

  if (toReopen.length === 0) {
    // Also check tasks without GID that might be missing
    const { rows: vibeOpen } = await pool.query(`
      SELECT COUNT(*) as cnt FROM tasks
      WHERE project_id = $1 AND deleted_at IS NULL AND status != 'completed'
    `, [VIBE_PROJECT_ID]);
    console.log(`ViBe open tasks: ${vibeOpen[0].cnt}`);
    console.log('Nothing to reopen. Counts may differ due to tasks without Asana GIDs.');
    await pool.end(); return;
  }

  // 3. Reopen them
  for (const t of toReopen) {
    await pool.query(`
      UPDATE tasks SET status = 'not_started', completed_at = NULL, completed_by = NULL, updated_at = NOW()
      WHERE id = $1
    `, [t.id]);
    console.log(`  Reopened: "${t.title}" (gid ${t.gid})`);
  }

  // 4. Print final count
  const { rows: after } = await pool.query(`
    SELECT COUNT(*) as cnt FROM tasks
    WHERE project_id = $1 AND deleted_at IS NULL AND status != 'completed'
  `, [VIBE_PROJECT_ID]);
  console.log(`\nViBe open tasks now: ${after[0].cnt}`);
  await pool.end();
}

main().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
