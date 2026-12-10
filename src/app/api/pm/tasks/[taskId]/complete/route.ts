import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tasks, sections, projects } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { logActivity } from '@/lib/activity';
import { dispatchEvent } from '@/lib/webhooks/dispatcher';
import { fireProjectWebhooks } from '@/lib/webhooks';
import { pusherServer, projectChannel, taskChannel } from '@/lib/pusher/server';
import { requireTaskWrite } from '@/lib/pm/access';
import { sectionForStatus, statusPatch } from '@/lib/pm/task-status';
import { onTaskChanged, reloadTask } from '@/lib/pm/task-events';
import { eq, and, isNull } from 'drizzle-orm';

export async function POST(_req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const [existing] = await db.select().from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)));
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const denied = await requireTaskWrite(user, existing.projectId);
  if (denied) return denied;
  // Idempotent: a double-click must not re-notify everyone or re-run rules.
  if (existing.status === 'completed') return NextResponse.json({ task: existing });

  // Auto-move to "Done" section if one exists
  const projectSections = await db.select().from(sections)
    .where(and(eq(sections.projectId, existing.projectId), eq(sections.orgId, user.orgId), eq(sections.isArchived, false)));
  const doneSection = sectionForStatus('completed', projectSections);

  const [task] = await db.transaction(async (tx) => {
    const [updated] = await tx.update(tasks).set({
      ...statusPatch('completed', existing.status, user.id),
      updatedAt: new Date(),
      ...(doneSection ? { sectionId: doneSection.id } : {}),
    }).where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId))).returning();
    await logActivity({
      taskId, projectId: existing.projectId, orgId: user.orgId, userId: user.id,
      action: 'completed', oldValue: existing.status, newValue: 'completed',
    }, tx);
    return [updated];
  });

  dispatchEvent({ eventType: 'task.completed', orgId: user.orgId, projectId: existing.projectId, taskId, triggeredBy: user.id, data: { title: existing.title } });
  const [proj] = await db.select({ name: projects.name }).from(projects)
    .where(and(eq(projects.id, existing.projectId), eq(projects.orgId, user.orgId))).limit(1);
  if (proj) {
    fireProjectWebhooks(user.orgId, existing.projectId, 'task.completed', {
      taskId, taskTitle: task.title, projectName: proj.name, projectId: existing.projectId, actorName: user.name, status: 'completed',
    }).catch(() => {});
  }

  // The checkbox completes through here, so "task completed" rules and
  // notifications must run here too — they used to fire only from PATCH.
  const run = await onTaskChanged(existing, task, { actorId: user.id, actorName: user.name });
  const finalTask = run.ran > 0 ? (await reloadTask(taskId, user.orgId)) ?? task : task;

  pusherServer.trigger(projectChannel(existing.projectId, user.orgId), 'task.updated', { task: finalTask }).catch(() => {});
  pusherServer.trigger(taskChannel(taskId), 'task.updated', { task: finalTask }).catch(() => {});
  return NextResponse.json({ task: finalTask });
}
