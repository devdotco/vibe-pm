import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tasks, sections } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { logActivity } from '@/lib/activity';
import { pusherServer, projectChannel, taskChannel } from '@/lib/pusher/server';
import { requireTaskWrite } from '@/lib/pm/access';
import { reopenedStatus, sectionForStatus, statusPatch } from '@/lib/pm/task-status';
import { onTaskChanged, reloadTask } from '@/lib/pm/task-events';
import { eq, and, isNull } from 'drizzle-orm';

/**
 * Unchecking a completed task. It goes back to in progress if work had
 * visibly started, otherwise not started; completed_at/by are cleared; and if
 * completion had moved it into "Done", it moves to the matching column again.
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const [existing] = await db.select().from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)));
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const denied = await requireTaskWrite(user, existing.projectId);
  if (denied) return denied;
  if (existing.status !== 'completed' && !existing.completedAt) return NextResponse.json({ task: existing });

  const next = reopenedStatus(existing, new Date().toISOString().slice(0, 10));
  const projectSections = await db.select().from(sections)
    .where(and(eq(sections.projectId, existing.projectId), eq(sections.orgId, user.orgId), eq(sections.isArchived, false)));
  const done = sectionForStatus('completed', projectSections);
  const target = done && existing.sectionId === done.id ? sectionForStatus(next, projectSections) : undefined;

  const [task] = await db.transaction(async (tx) => {
    const [updated] = await tx.update(tasks).set({
      ...statusPatch(next, 'completed', user.id),
      completedAt: null, completedBy: null, updatedAt: new Date(),
      ...(target ? { sectionId: target.id } : {}),
    }).where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId))).returning();
    await logActivity({ taskId, projectId: existing.projectId, orgId: user.orgId, userId: user.id, action: 'reopened', oldValue: existing.status, newValue: next }, tx);
    return [updated];
  });

  const run = await onTaskChanged(existing, task, { actorId: user.id, actorName: user.name });
  const finalTask = run.ran > 0 ? (await reloadTask(taskId, user.orgId)) ?? task : task;
  pusherServer.trigger(projectChannel(existing.projectId, user.orgId), 'task.updated', { task: finalTask }).catch(() => {});
  pusherServer.trigger(taskChannel(taskId), 'task.updated', { task: finalTask }).catch(() => {});
  return NextResponse.json({ task: finalTask });
}
