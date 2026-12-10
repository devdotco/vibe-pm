import { NextRequest, NextResponse } from 'next/server';
import { and, asc, eq, gt, inArray, isNull } from 'drizzle-orm';
import { db } from '@/lib/db';
import { tasks, users } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { logActivity } from '@/lib/activity';
import { positionBetween } from '@/lib/ordering';
import { pusherServer, projectChannel } from '@/lib/pusher/server';
import { dispatchEvent } from '@/lib/webhooks/dispatcher';
import { requireTaskWrite } from '@/lib/pm/access';
import { assigneeIdsByTask, insertAssigneeRows } from '@/lib/pm/assignees';
import { onTaskCreated } from '@/lib/pm/task-events';
import { autoWatch } from '@/lib/watchers';

/**
 * Duplicate a task: same project, section, details, labels, custom fields and
 * assignees, placed right below the original, not started. Comments,
 * attachments and subtasks are not copied.
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const [src] = await db.select().from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt))).limit(1);
  if (!src) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const denied = await requireTaskWrite(user, src.projectId);
  if (denied) return denied;

  const [next] = await db.select({ position: tasks.position }).from(tasks)
    .where(and(
      eq(tasks.projectId, src.projectId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt),
      src.sectionId ? eq(tasks.sectionId, src.sectionId) : isNull(tasks.sectionId),
      src.parentTaskId ? eq(tasks.parentTaskId, src.parentTaskId) : isNull(tasks.parentTaskId),
      gt(tasks.position, src.position),
    ))
    .orderBy(asc(tasks.position)).limit(1);
  const assigneeIds = (await assigneeIdsByTask(db, user.orgId, [src])).get(src.id) ?? [];

  const task = await db.transaction(async (tx) => {
    const [t] = await tx.insert(tasks).values({
      projectId: src.projectId, sectionId: src.sectionId, orgId: user.orgId,
      title: `${src.title} (copy)`.slice(0, 500), description: src.description,
      status: 'not_started', priority: src.priority, assigneeId: assigneeIds[0] ?? null,
      dueDate: src.dueDate, dueTime: src.dueTime, startDate: src.startDate,
      position: positionBetween(src.position, next?.position ?? null),
      parentTaskId: src.parentTaskId, isMilestone: src.isMilestone, labels: src.labels,
      estimatedMinutes: src.estimatedMinutes, customFields: src.customFields, createdBy: user.id,
    }).returning();
    await logActivity({ taskId: t.id, projectId: src.projectId, orgId: user.orgId, userId: user.id, action: 'created', metadata: { duplicatedFrom: src.id } }, tx);
    await insertAssigneeRows(tx, { taskId: t.id, orgId: user.orgId, assigneeIds, assignedBy: user.id });
    await autoWatch(t.id, user.orgId, user.id, tx);
    return t;
  });

  dispatchEvent({ eventType: 'task.created', orgId: user.orgId, projectId: src.projectId, taskId: task.id, triggeredBy: user.id, data: { title: task.title } });
  await onTaskCreated(task, { actorId: user.id, actorName: user.name }, assigneeIds);
  pusherServer.trigger(projectChannel(src.projectId, user.orgId), 'task.created', { task }).catch(() => {});

  const assignees = assigneeIds.length
    ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users)
        .where(and(inArray(users.id, assigneeIds), eq(users.orgId, user.orgId)))
    : [];
  return NextResponse.json({ task: { ...task, assignees, subtaskCount: 0, commentCount: 0, attachmentCount: 0 } }, { status: 201 });
}
