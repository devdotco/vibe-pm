import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tasks, sections, projects, users } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { logActivity } from '@/lib/activity';
import { dispatchEvent } from '@/lib/webhooks/dispatcher';
import { fireProjectWebhooks } from '@/lib/webhooks';
import { pusherServer, projectChannel } from '@/lib/pusher/server';
import { positionBetween } from '@/lib/ordering';
import { eq, and, isNull, asc, desc, inArray } from 'drizzle-orm';
import { sendTaskAssignedEmail } from '@/lib/email/notifications';
import { validate, CreateTaskSchema } from '@/lib/validate';
import { rateLimit } from '@/lib/rate-limit';
import { autoWatch } from '@/lib/watchers';
import { autoAttachForms } from '@/lib/forms/service';
import { requireTaskWrite } from '@/lib/pm/access';
import { insertAssigneeRows, normalizeAssigneeIds, assignedTo } from '@/lib/pm/assignees';
import { resolveCreateSectionId } from '@/lib/pm/sections';
import { STATUS_TO_SECTION, statusPatch } from '@/lib/pm/task-status';
import { onTaskCreated, reloadTask } from '@/lib/pm/task-events';

export async function GET(req: NextRequest) {
  const user = await requireUser();
  const { searchParams } = req.nextUrl;
  const projectId = searchParams.get('projectId');
  const conditions = [assignedTo(user.id, user.orgId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)];
  if (projectId) conditions.push(eq(tasks.projectId, projectId));
  const rows = await db.select().from(tasks).where(and(...conditions)).orderBy(asc(tasks.dueDate));
  return NextResponse.json({ tasks: rows });
}

export async function POST(req: NextRequest) {
  const user = await requireUser();
  if (!rateLimit(`tasks:${user.id}`, 60, 60_000)) {
    return NextResponse.json({ error: 'Too many requests. Slow down.' }, { status: 429 });
  }
  const body = await req.json().catch(() => null);
  const v = validate(CreateTaskSchema, body);
  if (!v.success) return v.response;
  const { projectId, sectionId: requestedSectionId, title, description, priority, assigneeId, dueDate, dueTime, startDate, labels, parentTaskId, estimatedMinutes, placement } = v.data;
  // The schema defaults status, so ask the raw body whether the caller chose one.
  const statusExplicit = typeof (body as { status?: unknown } | null)?.status === 'string';
  const status = v.data.status;

  // The project, and every id hanging off it, must be in the caller's
  // organization. Without this a task could be created — carrying the caller's
  // org_id — inside another tenant's project, where project-scoped views show it.
  const [project] = await db.select({ id: projects.id, name: projects.name }).from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.orgId, user.orgId))).limit(1);
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  const denied = await requireTaskWrite(user, projectId);
  if (denied) return denied;
  if (requestedSectionId) {
    const [s] = await db.select({ id: sections.id }).from(sections)
      .where(and(eq(sections.id, requestedSectionId), eq(sections.projectId, projectId), eq(sections.orgId, user.orgId))).limit(1);
    if (!s) return NextResponse.json({ error: 'Section not found' }, { status: 400 });
  }
  if (assigneeId) {
    const [u] = await db.select({ id: users.id }).from(users)
      .where(and(eq(users.id, assigneeId), eq(users.orgId, user.orgId))).limit(1);
    if (!u) return NextResponse.json({ error: 'Assignee not found' }, { status: 400 });
  }
  let parentSectionId: string | null = null;
  if (parentTaskId) {
    const [pt] = await db.select({ id: tasks.id, sectionId: tasks.sectionId, projectId: tasks.projectId }).from(tasks)
      .where(and(eq(tasks.id, parentTaskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt))).limit(1);
    if (!pt) return NextResponse.json({ error: 'Parent task not found' }, { status: 400 });
    parentSectionId = pt.projectId === projectId ? pt.sectionId : null;
  }

  // Where it goes — see resolveCreateSectionId. Only live sections are candidates.
  const sectionId = requestedSectionId !== undefined || parentTaskId
    ? resolveCreateSectionId({ requested: requestedSectionId, isSubtask: !!parentTaskId, parentSectionId, sections: [] })
    : resolveCreateSectionId({
        requested: undefined,
        status: statusExplicit ? status : null,
        statusToSection: STATUS_TO_SECTION,
        sections: await db.select({ id: sections.id, name: sections.name, position: sections.position }).from(sections)
          .where(and(eq(sections.projectId, projectId), eq(sections.orgId, user.orgId), eq(sections.isArchived, false))),
      });

  // New tasks land at the top of their section, or at the foot when asked.
  const bottom = placement === 'bottom';
  const [edge] = await db.select({ position: tasks.position }).from(tasks)
    .where(and(eq(tasks.projectId, projectId), sectionId ? eq(tasks.sectionId, sectionId) : isNull(tasks.sectionId), isNull(tasks.deletedAt)))
    .orderBy(bottom ? desc(tasks.position) : asc(tasks.position)).limit(1);
  const position = bottom ? positionBetween(edge?.position ?? null, null) : positionBetween(null, edge?.position ?? null);
  const assigneeIds = normalizeAssigneeIds(assigneeId);

  const [task] = await db.transaction(async (tx) => {
    const [task] = await tx.insert(tasks).values({
      projectId, sectionId, orgId: user.orgId, title, description,
      ...statusPatch(status ?? 'not_started', 'not_started', user.id),
      priority: priority ?? 'none', assigneeId: assigneeIds[0] ?? null, dueDate, dueTime, startDate,
      labels: labels ?? [], parentTaskId, estimatedMinutes, position, createdBy: user.id,
    }).returning();
    await logActivity({ taskId: task.id, projectId, orgId: user.orgId, userId: user.id, action: 'created' }, tx);
    // Both sides of the assignee record — see lib/pm/assignees.
    await insertAssigneeRows(tx, { taskId: task.id, orgId: user.orgId, assigneeIds, assignedBy: user.id });
    // auto-watch: creator
    await autoWatch(task.id, user.orgId, user.id, tx);
    // auto-watch: assignee (if set)
    for (const a of assigneeIds) if (a !== user.id) await autoWatch(task.id, user.orgId, a, tx);
    return [task];
  });

  // Forms set to auto-attach in this project. Best-effort and awaited, so the
  // response already carries them — the task drawer opens showing the
  // checklist rather than gaining one a moment later.
  await autoAttachForms(task);

  // async: fire webhook + pusher
  dispatchEvent({ eventType: 'task.created', orgId: user.orgId, projectId, taskId: task.id, triggeredBy: user.id, data: { title } });

  // fire cross-app webhook
  fireProjectWebhooks(user.orgId, projectId, 'task.created', {
    taskId: task.id,
    taskTitle: task.title,
    projectName: project.name,
    projectId,
    actorName: user.name,
    priority: task.priority,
  }).catch(() => {});

  // Inbox notifications and the project's "task created" automations.
  const run = await onTaskCreated(task, { actorId: user.id, actorName: user.name }, assigneeIds);
  const finalTask = run.ran > 0 ? (await reloadTask(task.id, user.orgId)) ?? task : task;
  pusherServer.trigger(projectChannel(projectId, user.orgId), 'task.created', { task: finalTask }).catch(() => {});

  // email notification: task assigned on creation
  if (assigneeId) {
    const [assignee] = await db.select({ email: users.email, name: users.name })
      .from(users).where(and(eq(users.id, assigneeId), eq(users.orgId, user.orgId))).limit(1);
    if (assignee && assignee.email !== user.email) {
      sendTaskAssignedEmail({
        taskId: task.id,
        taskTitle: task.title,
        projectName: project.name,
        recipientEmail: assignee.email,
        recipientName: assignee.name,
        actorName: user.name,
        commentText: undefined,
      }).catch(() => {});
    }
  }

  const finalIds = normalizeAssigneeIds(finalTask.assigneeId, assigneeIds);
  const assignees = finalIds.length
    ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users)
        .where(and(inArray(users.id, finalIds), eq(users.orgId, user.orgId)))
    : [];
  return NextResponse.json({ task: { ...finalTask, assignees, subtaskCount: 0, commentCount: 0, attachmentCount: 0 } }, { status: 201 });
}
