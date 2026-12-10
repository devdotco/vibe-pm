import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tasks, sections, projects, users } from '@/lib/db/schema';
import { requireServiceAuth } from '@/lib/auth/service';
import { logActivity } from '@/lib/activity';
import { autoAttachForms } from '@/lib/forms/service';
import { dispatchEvent } from '@/lib/webhooks/dispatcher';
import { positionBetween } from '@/lib/ordering';
import { eq, and, isNull, asc, desc } from 'drizzle-orm';
import { insertAssigneeRows, normalizeAssigneeIds, assignedTo } from '@/lib/pm/assignees';
import { statusPatch } from '@/lib/pm/task-status';
import { onTaskChanged, onTaskCreated } from '@/lib/pm/task-events';

export async function POST(req: NextRequest) {
  if (!requireServiceAuth(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { event, orgId, data } = await req.json();

  if (event === 'claude.create_task') {
    const { title, projectId, assigneeId, dueDate, sourceMessageId, createdByUserId } = data;
    // orgId and projectId both came from the caller with nothing checking
    // they agreed — a mismatch would have inserted the task under orgId
    // while it actually lives in a different org's project.
    if (!orgId || !projectId || !title) return NextResponse.json({ error: 'orgId, projectId and title required' }, { status: 400 });
    const [project] = await db.select({ id: projects.id, createdBy: projects.createdBy }).from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId))).limit(1);
    if (!project) return NextResponse.json({ error: 'projectId does not belong to orgId' }, { status: 400 });
    /*
     * `createdBy` used to fall back to `orgId` — an org id in a user-id
     * column, which then named nobody everywhere the task showed its author
     * (and broke the uuid cast outright for non-uuid org ids). A named
     * creator must be a real person in this org; with none named, the task
     * is attributed to the project's owner, as the signed chat webhook does.
     */
    let creatorId: string = project.createdBy;
    if (createdByUserId) {
      const [c] = await db.select({ id: users.id }).from(users)
        .where(and(eq(users.id, createdByUserId), eq(users.orgId, orgId))).limit(1);
      if (!c) return NextResponse.json({ error: 'createdByUserId does not belong to orgId' }, { status: 400 });
      creatorId = c.id;
    }
    if (assigneeId) {
      const [u] = await db.select({ id: users.id }).from(users)
        .where(and(eq(users.id, assigneeId), eq(users.orgId, orgId))).limit(1);
      if (!u) return NextResponse.json({ error: 'assigneeId does not belong to orgId' }, { status: 400 });
    }
    const [firstSection] = await db.select().from(sections)
      .where(and(eq(sections.projectId, projectId), eq(sections.orgId, orgId), eq(sections.isArchived, false)))
      .orderBy(asc(sections.position)).limit(1);
    const existing = await db.select({ position: tasks.position }).from(tasks)
      .where(and(eq(tasks.projectId, projectId), isNull(tasks.deletedAt)))
      .orderBy(desc(tasks.position)).limit(1);
    const position = positionBetween(existing[0]?.position ?? null, null);
    const [task] = await db.transaction(async (tx) => {
      const [t] = await tx.insert(tasks).values({
        projectId, sectionId: firstSection?.id, orgId, title,
        assigneeId: assigneeId || null, dueDate, sourceMessageId, position, createdBy: creatorId,
      }).returning();
      await logActivity({ taskId: t.id, projectId, orgId, userId: creatorId, action: 'created' }, tx);
      await insertAssigneeRows(tx, { taskId: t.id, orgId, assigneeIds: normalizeAssigneeIds(assigneeId), assignedBy: creatorId });
      return [t];
    });
    await autoAttachForms(task);
    dispatchEvent({ eventType: 'task.created', orgId, projectId, taskId: task.id, triggeredBy: creatorId, data: { title } });
    await onTaskCreated(task, { actorId: createdByUserId ?? null });
    return NextResponse.json({ task });
  }

  if (event === 'claude.complete_task') {
    const { taskId, completedByUserId } = data;
    const [existing] = await db.select().from(tasks).where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt)));
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    // The task's own org (not the body's orgId, which this event doesn't
    // even carry) is the source of truth; completedByUserId still needs to
    // resolve inside it.
    if (completedByUserId) {
      const [u] = await db.select({ id: users.id }).from(users)
        .where(and(eq(users.id, completedByUserId), eq(users.orgId, existing.orgId))).limit(1);
      if (!u) return NextResponse.json({ error: 'completedByUserId does not belong to this task\'s org' }, { status: 400 });
    }
    if (existing.status === 'completed') return NextResponse.json({ task: existing });
    const actorId: string | null = completedByUserId || null;
    const [task] = await db.transaction(async (tx) => {
      const [t] = await tx.update(tasks).set({ ...statusPatch('completed', existing.status, actorId), updatedAt: new Date() })
        .where(and(eq(tasks.id, taskId), eq(tasks.orgId, existing.orgId))).returning();
      // Activity needs a person; with none named, the task's creator stands in.
      await logActivity({ taskId, projectId: existing.projectId, orgId: existing.orgId, userId: actorId ?? existing.createdBy, action: 'completed', oldValue: existing.status, newValue: 'completed' }, tx);
      return [t];
    });
    dispatchEvent({ eventType: 'task.completed', orgId: existing.orgId, projectId: existing.projectId, taskId, triggeredBy: actorId ?? undefined, data: { title: existing.title } });
    await onTaskChanged(existing, task, { actorId });
    return NextResponse.json({ task });
  }

  if (event === 'claude.list_tasks') {
    // One canonical org id — the top-level `orgId` — not two possible
    // sources for the same fact. `data.orgId ?? orgId` meant a caller could
    // put one org in the envelope and a different one in `data` and get
    // whichever the `??` picked, which is exactly the kind of ambiguity that
    // makes "which org is this request actually for" the wrong question to
    // let the request answer twice.
    if (!orgId) return NextResponse.json({ error: 'orgId required' }, { status: 400 });
    const { projectId, status, assigneeId } = data;
    const conditions = [eq(tasks.orgId, orgId), isNull(tasks.deletedAt)];
    if (projectId) conditions.push(eq(tasks.projectId, projectId));
    if (status) conditions.push(eq(tasks.status, status));
    if (assigneeId) conditions.push(assignedTo(assigneeId, orgId));
    const rows = await db.select().from(tasks).where(and(...conditions)).limit(50);
    return NextResponse.json({ tasks: rows });
  }

  return NextResponse.json({ error: 'Unknown event' }, { status: 400 });
}
