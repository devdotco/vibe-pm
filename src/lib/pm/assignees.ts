import { and, asc, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { taskAssignees, tasks } from "@/lib/db/schema";

/*
 * One rule for who a task belongs to.
 *
 * Assignees lived in two places that disagreed: the task panel wrote only
 * `task_assignees`, while Home, the overdue cron and every count read
 * `tasks.assignee_id` — and CSV import wrote only `assignee_id`. So a task
 * assigned in the panel never showed on the assignee's Home, and an imported
 * task showed nobody in the panel.
 *
 * The invariant every write path keeps from now on:
 *   - every assignee has a `task_assignees` row;
 *   - `tasks.assignee_id` is the primary assignee: the first one added, and
 *     when that person is removed, the longest-standing one left (or NULL).
 *
 * Readers should use `assignedTo()` so a row written before this existed —
 * on either side — still counts.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbOrTx = typeof db | Tx;

// ── Pure rules (unit-tested) ──────────────────────────────────────────────────

/** The primary after someone is added: unchanged if there is one. */
export function primaryAfterAdd(currentPrimary: string | null, addedId: string): string {
  return currentPrimary ?? addedId;
}

/**
 * The primary after someone is removed. `remainingInOrder` is the assignees
 * still on the task, oldest assignment first.
 */
export function primaryAfterRemove(
  currentPrimary: string | null,
  removedId: string,
  remainingInOrder: string[],
): string | null {
  if (currentPrimary && currentPrimary !== removedId) return currentPrimary;
  return remainingInOrder.filter((id) => id !== removedId)[0] ?? null;
}

/**
 * What a "set THE assignee" write (PATCH assigneeId, bulk assign) means for the
 * rows: the new person gets a row, and the person it replaces loses theirs —
 * a single-assignee control replacing someone must not leave them silently
 * still assigned.
 */
export function planSetPrimary(
  currentPrimary: string | null,
  next: string | null,
): { add: string | null; remove: string | null } {
  if (currentPrimary === next) return { add: next, remove: null };
  return { add: next, remove: currentPrimary };
}

/** Distinct, ordered list of assignees for a new task. */
export function normalizeAssigneeIds(primary: string | null | undefined, extra: Array<string | null | undefined> = []): string[] {
  const out: string[] = [];
  for (const id of [primary, ...extra]) if (id && !out.includes(id)) out.push(id);
  return out;
}

// ── Database writes ───────────────────────────────────────────────────────────

async function orderedAssignees(client: DbOrTx, taskId: string, orgId: string): Promise<string[]> {
  const rows = await client
    .select({ userId: taskAssignees.userId })
    .from(taskAssignees)
    .where(and(eq(taskAssignees.taskId, taskId), eq(taskAssignees.orgId, orgId)))
    .orderBy(asc(taskAssignees.assignedAt));
  return rows.map((r) => r.userId);
}

/** Rows for a task just created. `assigneeIds[0]` must already be its `assignee_id`. */
export async function insertAssigneeRows(
  client: DbOrTx,
  input: { taskId: string; orgId: string; assigneeIds: string[]; assignedBy: string | null },
): Promise<void> {
  if (!input.assigneeIds.length) return;
  await client
    .insert(taskAssignees)
    .values(input.assigneeIds.map((userId) => ({ taskId: input.taskId, orgId: input.orgId, userId, assignedBy: input.assignedBy })))
    .onConflictDoNothing();
}

/** Add one assignee. Returns true when they were not already on the task. */
export async function addAssignee(
  client: DbOrTx,
  input: { taskId: string; orgId: string; userId: string; assignedBy: string | null },
): Promise<boolean> {
  const inserted = await client
    .insert(taskAssignees)
    .values({ taskId: input.taskId, orgId: input.orgId, userId: input.userId, assignedBy: input.assignedBy })
    .onConflictDoNothing()
    .returning({ id: taskAssignees.id });
  const [task] = await client.select({ assigneeId: tasks.assigneeId }).from(tasks)
    .where(and(eq(tasks.id, input.taskId), eq(tasks.orgId, input.orgId))).limit(1);
  if (task && !task.assigneeId) {
    await client.update(tasks).set({ assigneeId: primaryAfterAdd(task.assigneeId, input.userId), updatedAt: new Date() })
      .where(and(eq(tasks.id, input.taskId), eq(tasks.orgId, input.orgId)));
  }
  return inserted.length > 0 && task?.assigneeId !== input.userId;
}

/** Remove one assignee, promoting the next one if they were the primary. */
export async function removeAssignee(
  client: DbOrTx,
  input: { taskId: string; orgId: string; userId: string },
): Promise<void> {
  const before = await orderedAssignees(client, input.taskId, input.orgId);
  await client.delete(taskAssignees).where(and(
    eq(taskAssignees.taskId, input.taskId), eq(taskAssignees.orgId, input.orgId), eq(taskAssignees.userId, input.userId),
  ));
  const [task] = await client.select({ assigneeId: tasks.assigneeId }).from(tasks)
    .where(and(eq(tasks.id, input.taskId), eq(tasks.orgId, input.orgId))).limit(1);
  if (!task) return;
  const next = primaryAfterRemove(task.assigneeId, input.userId, before);
  if (next !== task.assigneeId) {
    await client.update(tasks).set({ assigneeId: next, updatedAt: new Date() })
      .where(and(eq(tasks.id, input.taskId), eq(tasks.orgId, input.orgId)));
  }
}

/**
 * Set the primary assignee (PATCH assigneeId, bulk assign, automations).
 * Callers that also write `tasks` themselves can pass `skipTaskUpdate`.
 */
export async function setPrimaryAssignee(
  client: DbOrTx,
  input: { taskId: string; orgId: string; previous: string | null; next: string | null; assignedBy: string | null; skipTaskUpdate?: boolean },
): Promise<void> {
  const plan = planSetPrimary(input.previous, input.next);
  if (plan.remove) {
    await client.delete(taskAssignees).where(and(
      eq(taskAssignees.taskId, input.taskId), eq(taskAssignees.orgId, input.orgId), eq(taskAssignees.userId, plan.remove),
    ));
  }
  if (plan.add) {
    await client.insert(taskAssignees)
      .values({ taskId: input.taskId, orgId: input.orgId, userId: plan.add, assignedBy: input.assignedBy })
      .onConflictDoNothing();
  }
  let primary = input.next;
  if (!primary) {
    // Cleared, but others may still be on the task: the invariant says one of them is primary.
    primary = (await orderedAssignees(client, input.taskId, input.orgId))[0] ?? null;
  }
  if (!input.skipTaskUpdate || primary !== input.next) {
    await client.update(tasks).set({ assigneeId: primary, updatedAt: new Date() })
      .where(and(eq(tasks.id, input.taskId), eq(tasks.orgId, input.orgId)));
  }
}

// ── Reading ───────────────────────────────────────────────────────────────────

/** "Assigned to this person", whichever side the assignment was recorded on. */
export function assignedTo(userId: string, orgId: string): SQL {
  return or(
    eq(tasks.assigneeId, userId),
    inArray(
      tasks.id,
      db.select({ id: taskAssignees.taskId }).from(taskAssignees)
        .where(and(eq(taskAssignees.userId, userId), eq(taskAssignees.orgId, orgId))),
    ),
  )!;
}

/**
 * Per-person workload counts (Home's collaborators), counting a task for each
 * of its assignees whichever table recorded them. Overdue uses the one
 * definition in lib/pm/task-status: past due and not completed.
 */
export async function assigneeWorkload(
  orgId: string,
  userIds: string[],
  opts: { today: string; weekAgo: Date; weekAhead: string },
): Promise<Map<string, { overdue: number; completedThisWeek: number; upcoming: number }>> {
  const out = new Map<string, { overdue: number; completedThisWeek: number; upcoming: number }>();
  if (!userIds.length) return out;
  const ids = sql.join(userIds.map((id) => sql`${id}::uuid`), sql`, `);
  const res = await db.execute<{ user_id: string; overdue: number; completed: number; upcoming: number }>(sql`
    SELECT a.user_id,
      count(*) FILTER (WHERE t.status <> 'completed' AND t.due_date < ${opts.today})::int AS overdue,
      count(*) FILTER (WHERE t.status = 'completed' AND t.completed_at >= ${opts.weekAgo.toISOString()}::timestamptz)::int AS completed,
      count(*) FILTER (WHERE t.status <> 'completed' AND t.due_date >= ${opts.today} AND t.due_date <= ${opts.weekAhead})::int AS upcoming
    FROM (
      SELECT id AS task_id, assignee_id AS user_id FROM tasks
        WHERE org_id = ${orgId} AND assignee_id IN (${ids})
      UNION
      SELECT task_id, user_id FROM task_assignees
        WHERE org_id = ${orgId} AND user_id IN (${ids})
    ) a
    JOIN tasks t ON t.id = a.task_id AND t.org_id = ${orgId} AND t.deleted_at IS NULL
    GROUP BY a.user_id
  `);
  for (const r of res.rows) {
    out.set(r.user_id, { overdue: Number(r.overdue), completedThisWeek: Number(r.completed), upcoming: Number(r.upcoming) });
  }
  return out;
}

/** Every assignee id of these tasks, from both sides, keyed by task. */
export async function assigneeIdsByTask(
  client: DbOrTx,
  orgId: string,
  rows: Array<{ id: string; assigneeId: string | null }>,
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  for (const r of rows) map.set(r.id, r.assigneeId ? [r.assigneeId] : []);
  if (!rows.length) return map;
  const extra = await client.select({ taskId: taskAssignees.taskId, userId: taskAssignees.userId })
    .from(taskAssignees)
    .where(and(inArray(taskAssignees.taskId, rows.map((r) => r.id)), eq(taskAssignees.orgId, orgId)));
  for (const e of extra) {
    const list = map.get(e.taskId) ?? [];
    if (!list.includes(e.userId)) list.push(e.userId);
    map.set(e.taskId, list);
  }
  return map;
}
