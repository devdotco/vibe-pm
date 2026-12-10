import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tasks, users } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { logActivity } from '@/lib/activity';
import { eq, and, isNull, asc } from 'drizzle-orm';
import { requireTaskWrite } from '@/lib/pm/access';
import { insertAssigneeRows, normalizeAssigneeIds } from '@/lib/pm/assignees';
import { onTaskCreated } from '@/lib/pm/task-events';
import { autoWatch } from '@/lib/watchers';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const subtasks = await db.select().from(tasks)
    .where(and(eq(tasks.parentTaskId, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)))
    .orderBy(asc(tasks.position));
  return NextResponse.json({ subtasks });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const [parent] = await db.select().from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)));
  if (!parent) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const denied = await requireTaskWrite(user, parent.projectId);
  if (denied) return denied;
  const { title, assigneeId, dueDate } = await req.json().catch(() => ({}));
  if (!title || typeof title !== 'string' || title.length > 500) {
    return NextResponse.json({ error: 'title is required and must be 500 characters or fewer' }, { status: 400 });
  }
  if (assigneeId) {
    const [u] = await db.select({ id: users.id }).from(users)
      .where(and(eq(users.id, assigneeId), eq(users.orgId, user.orgId))).limit(1);
    if (!u) return NextResponse.json({ error: 'Assignee not found' }, { status: 400 });
  }
  const [subtask] = await db.transaction(async (tx) => {
    const [s] = await tx.insert(tasks).values({
      projectId: parent.projectId, sectionId: parent.sectionId, orgId: user.orgId,
      title, assigneeId: assigneeId || null, dueDate: dueDate || null, parentTaskId: taskId, position: Date.now(), createdBy: user.id,
    }).returning();
    await logActivity({ taskId: s.id, projectId: parent.projectId, orgId: user.orgId, userId: user.id, action: 'created' }, tx);
    await insertAssigneeRows(tx, { taskId: s.id, orgId: user.orgId, assigneeIds: normalizeAssigneeIds(assigneeId), assignedBy: user.id });
    await autoWatch(s.id, user.orgId, user.id, tx);
    return [s];
  });
  await onTaskCreated(subtask, { actorId: user.id, actorName: user.name });
  return NextResponse.json({ subtask }, { status: 201 });
}
