import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tasks, taskRecurrence, taskActivity, type Automation } from '@/lib/db/schema';
import { logActivity } from '@/lib/activity';
import { assigneeIdsByTask, insertAssigneeRows } from '@/lib/pm/assignees';
import { loadAutomations, runAutomations, snapshot } from '@/lib/pm/automations';
import { createNotifications } from '@/lib/pm/notifications';
import { onTaskCreated } from '@/lib/pm/task-events';
import { requireCronAuth } from '@/lib/auth/service';
import { dispatchEvent } from '@/lib/webhooks/dispatcher';
import { and, eq, inArray, isNull, lte, ne } from 'drizzle-orm';
import { sql } from 'drizzle-orm';

function nextOccurrence(rec: typeof taskRecurrence.$inferSelect): string | null {
  const base = new Date(rec.nextDueDate + 'T00:00:00Z');

  if (rec.frequency === 'daily') {
    base.setUTCDate(base.getUTCDate() + rec.interval);
    return base.toISOString().slice(0, 10);
  }

  if (rec.frequency === 'biweekly') {
    base.setUTCDate(base.getUTCDate() + rec.interval * 14);
    return base.toISOString().slice(0, 10);
  }

  if (rec.frequency === 'weekly') {
    if (rec.daysOfWeek && rec.daysOfWeek.length > 0) {
      // Find the next matching day after base
      const sorted = [...rec.daysOfWeek].sort((a, b) => a - b);
      for (let i = 1; i <= 7; i++) {
        const candidate = new Date(base);
        candidate.setUTCDate(base.getUTCDate() + i);
        const dow = candidate.getUTCDay() === 0 ? 7 : candidate.getUTCDay(); // ISO: 1=Mon
        if (sorted.includes(dow)) return candidate.toISOString().slice(0, 10);
      }
    }
    base.setUTCDate(base.getUTCDate() + rec.interval * 7);
    return base.toISOString().slice(0, 10);
  }

  if (rec.frequency === 'monthly') {
    const targetDay = rec.dayOfMonth ?? base.getUTCDate();
    base.setUTCMonth(base.getUTCMonth() + rec.interval);
    // clamp to last day of month
    const maxDay = new Date(base.getUTCFullYear(), base.getUTCMonth() + 1, 0).getUTCDate();
    base.setUTCDate(Math.min(targetDay, maxDay));
    return base.toISOString().slice(0, 10);
  }

  if (rec.frequency === 'quarterly') {
    base.setUTCMonth(base.getUTCMonth() + rec.interval * 3);
    return base.toISOString().slice(0, 10);
  }

  return null;
}

export async function GET(req: NextRequest) {
  if (!requireCronAuth(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const today = new Date().toISOString().split('T')[0]!;
  const nowTime = new Date().toTimeString().slice(0, 5);

  // ── Overdue notifications + "task overdue" automations ─────────────────────
  // Overdue is one definition everywhere (lib/pm/task-status isOverdue): past
  // due and not completed. Blocked tasks count — a blocked task past its date
  // is still late, and Portfolio and project stats say so too.
  const overdueTasks = await db.select().from(tasks).where(
    and(
      isNull(tasks.deletedAt),
      sql`(
        ${tasks.dueDate} < ${today}
        OR (${tasks.dueDate} = ${today} AND ${tasks.dueTime} IS NOT NULL AND ${tasks.dueTime} < ${nowTime}::time)
      )`,
      ne(tasks.status, 'completed'),
    )
  ).limit(500);

  // Every assignee, from both tables — see lib/pm/assignees.
  const assigneesOf = new Map<string, string[]>();
  for (const orgId of new Set(overdueTasks.map((t) => t.orgId))) {
    const m = await assigneeIdsByTask(db, orgId, overdueTasks.filter((t) => t.orgId === orgId));
    for (const [k, v] of m) assigneesOf.set(k, v);
  }

  // A task fires its overdue rules once per due date, not on every cron run:
  // the marker row records which due date it already fired for.
  const markers = overdueTasks.length
    ? await db.select({ taskId: taskActivity.taskId, newValue: taskActivity.newValue }).from(taskActivity)
        .where(and(inArray(taskActivity.taskId, overdueTasks.map((t) => t.id)), eq(taskActivity.action, 'overdue_marker')))
    : [];
  const fired = new Set(markers.map((m) => `${m.taskId}:${m.newValue}`));
  const rulesByProject = new Map<string, Automation[]>();

  let processed = 0;
  let automated = 0;
  for (const task of overdueTasks) {
    const firstTime = !fired.has(`${task.id}:${task.dueDate}`);
    if (firstTime) {
      await dispatchEvent({ eventType: 'task.overdue', orgId: task.orgId, projectId: task.projectId, taskId: task.id, data: { title: task.title } });
    }
    // De-duplicated: no second unread "overdue" for the same task.
    await createNotifications({
      orgId: task.orgId, type: 'task.overdue', taskId: task.id, projectId: task.projectId,
      userIds: assigneesOf.get(task.id) ?? [],
    });
    if (firstTime) {
      const key = `${task.orgId}:${task.projectId}`;
      if (!rulesByProject.has(key)) rulesByProject.set(key, await loadAutomations(task.orgId, task.projectId));
      const rules = rulesByProject.get(key)!;
      if (rules.some((r) => r.triggerType === 'task.overdue')) {
        const run = await runAutomations({ kind: 'overdue', task: snapshot(task) }, { actorId: null }, rules);
        automated += run.ran;
      }
      await logActivity({
        taskId: task.id, projectId: task.projectId, orgId: task.orgId, userId: task.createdBy,
        action: 'overdue_marker', newValue: task.dueDate,
      }).catch(() => {});
    }
    processed++;
  }

  // ── Recurring task generation ─────────────────────────────────────────────
  const dueRecurrences = await db.select().from(taskRecurrence)
    .where(lte(taskRecurrence.nextDueDate, today));

  let generated = 0;
  for (const rec of dueRecurrences) {
    const [base] = await db.select().from(tasks).where(sql`${tasks.id} = ${rec.taskId}`);
    if (!base) continue;

    // Same assignees as the task it repeats, on both sides of the record.
    const baseAssignees = (await assigneeIdsByTask(db, base.orgId, [base])).get(base.id) ?? [];

    // Create new task copying the base
    const [created] = await db.insert(tasks).values({
      projectId: base.projectId,
      sectionId: base.sectionId,
      orgId: base.orgId,
      title: base.title,
      description: base.description,
      status: 'not_started',
      priority: base.priority,
      assigneeId: baseAssignees[0] ?? null,
      dueDate: rec.nextDueDate,
      startDate: null,
      labels: base.labels,
      estimatedMinutes: base.estimatedMinutes,
      parentTaskId: null,
      position: base.position + 0.001,
      createdBy: base.createdBy,
    }).returning();
    if (created) {
      await insertAssigneeRows(db, { taskId: created.id, orgId: base.orgId, assigneeIds: baseAssignees, assignedBy: null });
      await onTaskCreated(created, { actorId: null }, baseAssignees);
    }

    const newOccurrenceCount = rec.occurrenceCount + 1;
    const nextDue = nextOccurrence(rec);

    const shouldStop = !nextDue
      || (rec.maxOccurrences != null && newOccurrenceCount >= rec.maxOccurrences)
      || (rec.endDate != null && nextDue > rec.endDate);

    if (shouldStop) {
      await db.delete(taskRecurrence).where(sql`${taskRecurrence.id} = ${rec.id}`);
    } else {
      await db.update(taskRecurrence).set({
        nextDueDate: nextDue!,
        occurrenceCount: newOccurrenceCount,
      }).where(sql`${taskRecurrence.id} = ${rec.id}`);
    }

    generated++;
  }

  return NextResponse.json({ processed, automated, generated });
}
