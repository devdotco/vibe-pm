import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tasks, projects, users, sections } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { logActivity } from '@/lib/activity';
import { fireProjectWebhooks } from '@/lib/webhooks';
import { pusherServer, projectChannel, taskChannel } from '@/lib/pusher/server';
import { eq, and, isNull } from 'drizzle-orm';
import { sendTaskAssignedEmail } from '@/lib/email/notifications';
import { validate, UpdateTaskSchema } from '@/lib/validate';
import { dispatchEvent } from '@/lib/webhooks/dispatcher';
import { requireTaskWrite } from '@/lib/pm/access';
import { setPrimaryAssignee } from '@/lib/pm/assignees';
import { sectionForStatus, statusPatch } from '@/lib/pm/task-status';
import { onTaskChanged, reloadTask } from '@/lib/pm/task-events';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const [task] = await db.select().from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)));
  if (!task) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ task });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const parsed = validate(UpdateTaskSchema, await req.json().catch(() => null));
  if (!parsed.success) return parsed.response;
  const body = parsed.data;
  const [existing] = await db.select().from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)));
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const denied = await requireTaskWrite(user, existing.projectId);
  if (denied) return denied;

  // Every id the body names must belong to this organization; a section must
  // also belong to this task's project, or the task vanishes from every board.
  if (body.sectionId) {
    const [s] = await db.select({ id: sections.id }).from(sections)
      .where(and(eq(sections.id, body.sectionId), eq(sections.projectId, existing.projectId), eq(sections.orgId, user.orgId)));
    if (!s) return NextResponse.json({ error: 'Section not found' }, { status: 400 });
  }
  if (body.assigneeId) {
    const [u] = await db.select({ id: users.id }).from(users)
      .where(and(eq(users.id, body.assigneeId), eq(users.orgId, user.orgId)));
    if (!u) return NextResponse.json({ error: 'Assignee not found' }, { status: 400 });
  }
  if (body.parentTaskId) {
    const [p] = await db.select({ id: tasks.id }).from(tasks)
      .where(and(eq(tasks.id, body.parentTaskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)));
    if (!p || body.parentTaskId === taskId) return NextResponse.json({ error: 'Parent task not found' }, { status: 400 });
  }

  // When status changes, auto-move to the matching section on the board
  const newStatus = body.status;
  if (newStatus && newStatus !== existing.status && body.sectionId === undefined) {
    const projectSections = await db.select().from(sections)
      .where(and(eq(sections.projectId, existing.projectId), eq(sections.orgId, user.orgId), eq(sections.isArchived, false)));
    const match = sectionForStatus(newStatus, projectSections);
    if (match) body.sectionId = match.id;
  }

  // Status and the completion columns move together — see lib/pm/task-status.
  const { status: _status, assigneeId: newAssigneeId, ...rest } = body;
  const completion = newStatus !== undefined ? statusPatch(newStatus, existing.status, user.id) : {};
  const assigneeChanged = newAssigneeId !== undefined && newAssigneeId !== existing.assigneeId;

  const [task] = await db.transaction(async (tx) => {
    const [updated] = await tx.update(tasks).set({ ...rest, ...completion, updatedAt: new Date() })
      .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId))).returning();

    // assignee_id and task_assignees stay in step — see lib/pm/assignees.
    if (assigneeChanged) {
      await setPrimaryAssignee(tx, {
        taskId, orgId: user.orgId, previous: existing.assigneeId, next: newAssigneeId ?? null, assignedBy: user.id,
      });
    }

    // log field changes
    const trackFields: Array<[keyof typeof body, string]> = [
      ['status', 'status_changed'], ['priority', 'priority_changed'],
      ['dueDate', 'due_date_changed'], ['title', 'title_changed'],
      ['assigneeId', 'assigned'],
    ];
    for (const [field, action] of trackFields) {
      if (body[field] !== undefined && body[field] !== existing[field as keyof typeof existing]) {
        const reopened = field === 'status' && existing.status === 'completed';
        await logActivity({
          taskId, projectId: existing.projectId, orgId: user.orgId, userId: user.id,
          action: reopened ? 'reopened' : field === 'status' && body.status === 'completed' ? 'completed' : action,
          oldValue: String(existing[field as keyof typeof existing] ?? ''),
          newValue: String(body[field] ?? ''),
        }, tx);
      }
    }
    if (body.isMilestone !== undefined && body.isMilestone !== existing.isMilestone) {
      await logActivity({
        taskId, projectId: existing.projectId, orgId: user.orgId, userId: user.id,
        action: body.isMilestone ? 'marked_milestone' : 'unmarked_milestone',
      }, tx);
    }
    return [updated];
  });

  // email notification: assignee changed
  if (newAssigneeId && assigneeChanged) {
    (async () => {
      const [proj] = await db.select({ name: projects.name }).from(projects)
        .where(and(eq(projects.id, existing.projectId), eq(projects.orgId, user.orgId))).limit(1);
      const [assignee] = await db.select({ email: users.email, name: users.name })
        .from(users).where(and(eq(users.id, newAssigneeId), eq(users.orgId, user.orgId))).limit(1);
      if (proj && assignee && assignee.email !== user.email) {
        sendTaskAssignedEmail({
          taskId,
          taskTitle: task.title,
          projectName: proj.name,
          recipientEmail: assignee.email,
          recipientName: assignee.name,
          actorName: user.name,
        }).catch(() => {});
      }
    })().catch(() => {});
  }

  // fire cross-app webhook
  const [proj] = await db.select({ name: projects.name }).from(projects)
    .where(and(eq(projects.id, existing.projectId), eq(projects.orgId, user.orgId))).limit(1);
  if (proj) {
    const webhookEvent = task.status === 'completed' && existing.status !== 'completed' ? 'task.completed' : 'task.updated';
    fireProjectWebhooks(user.orgId, existing.projectId, webhookEvent, {
      taskId: task.id,
      taskTitle: task.title,
      projectName: proj.name,
      projectId: existing.projectId,
      actorName: user.name,
      status: task.status,
    }).catch(() => {});
  }
  if (task.status === 'completed' && existing.status !== 'completed') {
    dispatchEvent({ eventType: 'task.completed', orgId: user.orgId, projectId: existing.projectId, taskId, triggeredBy: user.id, data: { title: task.title } });
  }

  // Notifications + automations (lib/pm/automations). Never fails the response.
  const run = await onTaskChanged(existing, task, { actorId: user.id, actorName: user.name }, {
    assigneesAdded: assigneeChanged && newAssigneeId ? [newAssigneeId] : [],
  });
  const finalTask = run.ran > 0 ? (await reloadTask(taskId, user.orgId)) ?? task : task;

  pusherServer.trigger(projectChannel(existing.projectId, user.orgId), 'task.updated', { task: finalTask }).catch(() => {});
  pusherServer.trigger(taskChannel(taskId), 'task.updated', { task: finalTask }).catch(() => {});

  return NextResponse.json({ task: finalTask });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const [existing] = await db.select({ id: tasks.id, projectId: tasks.projectId }).from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)));
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const denied = await requireTaskWrite(user, existing.projectId);
  if (denied) return denied;
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.update(tasks).set({ deletedAt: now })
      .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId)));
    // Its subtasks go with it, or they would linger in My Tasks with no parent.
    await tx.update(tasks).set({ deletedAt: now })
      .where(and(eq(tasks.parentTaskId, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)));
    await logActivity({ taskId, projectId: existing.projectId, orgId: user.orgId, userId: user.id, action: 'deleted' }, tx);
  });
  pusherServer.trigger(projectChannel(existing.projectId, user.orgId), 'task.deleted', { id: taskId }).catch(() => {});
  return NextResponse.json({ success: true });
}
