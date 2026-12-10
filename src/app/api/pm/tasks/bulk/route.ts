import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tasks, taskActivity, users, sections, type Automation } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { validate, BulkActionSchema } from '@/lib/validate';
import { rateLimit } from '@/lib/rate-limit';
import { requireTaskWrite } from '@/lib/pm/access';
import { setPrimaryAssignee } from '@/lib/pm/assignees';
import { loadAutomations } from '@/lib/pm/automations';
import { isTaskStatus, statusPatch } from '@/lib/pm/task-status';
import { onTaskChanged } from '@/lib/pm/task-events';
import { eq, and, inArray, isNull } from 'drizzle-orm';

const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'];

export async function POST(req: NextRequest) {
  const user = await requireUser();
  if (!rateLimit(`bulk:${user.id}`, 20, 60_000)) {
    return NextResponse.json({ error: 'Too many requests. Slow down.' }, { status: 429 });
  }

  const body = await req.json().catch(() => null);
  const v = validate(BulkActionSchema, body);
  if (!v.success) return v.response;
  const { taskIds, action, value } = v.data;

  // verify all taskIds belong to the user's org
  const owned = await db
    .select()
    .from(tasks)
    .where(and(inArray(tasks.id, taskIds), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)));

  if (owned.length !== taskIds.length) {
    return NextResponse.json({ error: 'One or more tasks not found' }, { status: 403 });
  }

  // Every project touched must allow this caller to change tasks (viewers cannot).
  for (const projectId of new Set(owned.map((t) => t.projectId))) {
    const denied = await requireTaskWrite(user, projectId);
    if (denied) return denied;
  }

  // `value` (the assignee or section id for 'assign'/'move_section') was
  // never checked against the org — it just got written straight onto every
  // task. Not a cross-tenant read on its own (nothing here is scoped by
  // assigneeId/sectionId), but a bad id silently corrupts the task instead
  // of failing the request.
  if (action === 'assign' && value) {
    const [u] = await db.select({ id: users.id }).from(users)
      .where(and(eq(users.id, value), eq(users.orgId, user.orgId))).limit(1);
    if (!u) return NextResponse.json({ error: 'Assignee not found' }, { status: 400 });
  }
  let targetSection: { id: string; projectId: string } | undefined;
  if (action === 'move_section' && value) {
    [targetSection] = await db.select({ id: sections.id, projectId: sections.projectId }).from(sections)
      .where(and(eq(sections.id, value), eq(sections.orgId, user.orgId))).limit(1);
    if (!targetSection) return NextResponse.json({ error: 'Section not found' }, { status: 400 });
  }
  if (action === 'change_status' && value && !isTaskStatus(value)) {
    return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
  }
  if (action === 'change_priority' && value && !PRIORITIES.includes(value)) {
    return NextResponse.json({ error: 'Invalid priority' }, { status: 400 });
  }

  const now = new Date();
  let updated = 0;
  const updatedTasks: typeof tasks.$inferSelect[] = [];
  const changes: Array<{ before: typeof tasks.$inferSelect; after: typeof tasks.$inferSelect; assigned?: string }> = [];

  await db.transaction(async (tx) => {
    for (const task of owned) {
      let patch: Partial<typeof tasks.$inferInsert> = {};
      let activityAction: string = action;
      let oldValue: string | undefined;
      let newValue: string | undefined;
      let assigned: string | undefined;

      switch (action) {
        case 'complete':
          if (task.status === 'completed') continue;
          patch = statusPatch('completed', task.status, user.id, now);
          oldValue = task.status;
          newValue = 'completed';
          activityAction = 'completed';
          break;
        case 'assign':
          if (!value || value === task.assigneeId) continue;
          // Both sides of the assignee record — see lib/pm/assignees.
          await setPrimaryAssignee(tx, { taskId: task.id, orgId: user.orgId, previous: task.assigneeId, next: value, assignedBy: user.id, skipTaskUpdate: true });
          patch = { assigneeId: value };
          oldValue = task.assigneeId ?? undefined;
          newValue = value;
          assigned = value;
          activityAction = 'assigned';
          break;
        case 'change_status':
          if (!value || value === task.status) continue;
          patch = statusPatch(value, task.status, user.id, now);
          oldValue = task.status;
          newValue = value;
          activityAction = task.status === 'completed' ? 'reopened' : 'status_changed';
          break;
        case 'change_priority':
          if (!value) continue;
          patch = { priority: value };
          oldValue = task.priority;
          newValue = value;
          activityAction = 'priority_changed';
          break;
        case 'move_section':
          // A section from another project would hide the task from every board.
          if (targetSection && targetSection.projectId !== task.projectId) continue;
          patch = { sectionId: value ?? null };
          newValue = value;
          activityAction = 'moved';
          break;
        case 'add_label':
          if (!value) continue;
          if (task.labels.includes(value)) continue;
          patch = { labels: [...task.labels, value] };
          newValue = value;
          activityAction = 'label_added';
          break;
        case 'remove_label':
          if (!value) continue;
          patch = { labels: task.labels.filter((l) => l !== value) };
          oldValue = value;
          activityAction = 'label_removed';
          break;
        case 'delete':
          patch = { deletedAt: now };
          activityAction = 'deleted';
          break;
      }

      const [updatedTask] = await tx
        .update(tasks)
        .set({ ...patch, updatedAt: now })
        .where(and(eq(tasks.id, task.id), eq(tasks.orgId, user.orgId)))
        .returning();

      await tx.insert(taskActivity).values({
        taskId: task.id,
        projectId: task.projectId,
        orgId: user.orgId,
        userId: user.id,
        action: activityAction,
        oldValue,
        newValue,
      });

      if (updatedTask) {
        updatedTasks.push(updatedTask);
        if (action !== 'delete') changes.push({ before: task, after: updatedTask, assigned });
      }
      updated++;
    }
  });

  // Notifications and automations, as if each task had been edited on its own.
  const rulesByProject = new Map<string, Automation[]>();
  for (const c of changes) {
    if (!rulesByProject.has(c.after.projectId)) rulesByProject.set(c.after.projectId, await loadAutomations(user.orgId, c.after.projectId));
    await onTaskChanged(c.before, c.after, { actorId: user.id, actorName: user.name },
      { assigneesAdded: c.assigned ? [c.assigned] : [] }, rulesByProject.get(c.after.projectId));
  }

  return NextResponse.json({ updated, tasks: updatedTasks });
}
