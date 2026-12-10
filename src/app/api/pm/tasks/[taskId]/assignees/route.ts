import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { taskAssignees, tasks, users, projects } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { logActivity } from '@/lib/activity';
import { eq, and, isNull, asc } from 'drizzle-orm';
import { requireTaskWrite } from '@/lib/pm/access';
import { addAssignee } from '@/lib/pm/assignees';
import { onTaskChanged, reloadTask } from '@/lib/pm/task-events';
import { sendTaskAssignedEmail } from '@/lib/email/notifications';
import { pusherServer, taskChannel, projectChannel } from '@/lib/pusher/server';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(taskAssignees)
    .innerJoin(users, eq(taskAssignees.userId, users.id))
    .where(and(eq(taskAssignees.taskId, taskId), eq(taskAssignees.orgId, user.orgId), eq(users.orgId, user.orgId)))
    .orderBy(asc(taskAssignees.assignedAt));
  // The primary (tasks.assignee_id) shows even if it predates its task_assignees row.
  const [task] = await db.select({ assigneeId: tasks.assigneeId }).from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId))).limit(1);
  if (task?.assigneeId && !rows.some((r) => r.id === task.assigneeId)) {
    const [p] = await db.select({ id: users.id, name: users.name, email: users.email }).from(users)
      .where(and(eq(users.id, task.assigneeId), eq(users.orgId, user.orgId))).limit(1);
    if (p) rows.unshift(p);
  }
  return NextResponse.json({ assignees: rows });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const [task] = await db.select().from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)));
  if (!task) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const denied = await requireTaskWrite(user, task.projectId);
  if (denied) return denied;
  const { userId } = (await req.json().catch(() => ({}))) as { userId?: unknown };
  // The assignee must be a member of THIS organization. Unchecked, any user id
  // could be attached, and GET's join then returned that person's name and
  // email — another tenant's directory, one guessed id at a time.
  if (typeof userId !== 'string') return NextResponse.json({ error: 'userId required' }, { status: 400 });
  const [member] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.id, userId), eq(users.orgId, user.orgId))).limit(1);
  if (!member) return NextResponse.json({ error: 'User not found' }, { status: 400 });
  // Writes both sides — task_assignees AND tasks.assignee_id when this is the
  // first assignee — so Home, the overdue cron and counts see it too.
  const added = await db.transaction(async (tx) => {
    const added = await addAssignee(tx, { taskId, orgId: user.orgId, userId, assignedBy: user.id });
    if (added) await logActivity({ taskId, projectId: task.projectId, orgId: user.orgId, userId: user.id, action: 'assigned', newValue: userId }, tx);
    return added;
  });
  const [assignee] = await db.select().from(taskAssignees)
    .where(and(eq(taskAssignees.taskId, taskId), eq(taskAssignees.userId, userId), eq(taskAssignees.orgId, user.orgId))).limit(1);

  if (added) {
    const after = (await reloadTask(taskId, user.orgId)) ?? task;
    await onTaskChanged(task, after, { actorId: user.id, actorName: user.name }, { assigneesAdded: [userId] });
    pusherServer.trigger(projectChannel(task.projectId, user.orgId), 'task.updated', { task: after }).catch(() => {});
  }

  // Send email notification to the assignee (fire and forget)
  if (added && userId !== user.id) {
    db.select({ id: users.id, name: users.name, email: users.email })
      .from(users).where(eq(users.id, userId)).limit(1)
      .then(async ([assigneeUser]) => {
        if (!assigneeUser?.email) return;
        const [project] = await db.select({ name: projects.name }).from(projects).where(and(eq(projects.id, task.projectId), eq(projects.orgId, user.orgId))).limit(1);
        sendTaskAssignedEmail({
          taskId,
          taskTitle: task.title,
          projectName: project?.name ?? 'erp.io PM',
          taskUrl: `${process.env.NEXT_PUBLIC_APP_URL ?? 'https://app.erp.io/pm'}/projects/${task.projectId}?task=${taskId}`,
          recipientEmail: assigneeUser.email,
          recipientName: assigneeUser.name,
          actorName: user.name,
        }).catch(() => {});
      }).catch(() => {});
  }

  pusherServer.trigger(taskChannel(taskId), 'task.updated', {}).catch(() => {});
  return NextResponse.json({ assignee }, { status: 201 });
}
