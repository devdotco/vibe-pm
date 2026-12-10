import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tasks } from '@/lib/db/schema';
import { requireTaskWrite } from '@/lib/pm/access';
import { removeAssignee } from '@/lib/pm/assignees';
import { reloadTask } from '@/lib/pm/task-events';
import { requireUser } from '@/lib/auth/session';
import { logActivity } from '@/lib/activity';
import { pusherServer, taskChannel, projectChannel } from '@/lib/pusher/server';
import { eq, and } from 'drizzle-orm';

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ taskId: string; uid: string }> }) {
  const user = await requireUser();
  const { taskId, uid } = await params;
  const [task] = await db.select().from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId)));
  if (!task) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const denied = await requireTaskWrite(user, task.projectId);
  if (denied) return denied;
  await db.transaction(async (tx) => {
    // Also moves tasks.assignee_id on to the next assignee when this was the primary.
    await removeAssignee(tx, { taskId, orgId: user.orgId, userId: uid });
    await logActivity({ taskId, projectId: task.projectId, orgId: user.orgId, userId: user.id, action: 'unassigned', oldValue: uid }, tx);
  });
  const after = await reloadTask(taskId, user.orgId);
  if (after) pusherServer.trigger(projectChannel(task.projectId, user.orgId), 'task.updated', { task: after }).catch(() => {});
  pusherServer.trigger(taskChannel(taskId), 'task.updated', {}).catch(() => {});
  return NextResponse.json({ success: true });
}
