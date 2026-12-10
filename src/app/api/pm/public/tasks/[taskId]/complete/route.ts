import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tasks, users } from '@/lib/db/schema';
import { requireServiceAuth } from '@/lib/auth/service';
import { logActivity } from '@/lib/activity';
import { dispatchEvent } from '@/lib/webhooks/dispatcher';
import { eq, and, isNull } from 'drizzle-orm';
import { statusPatch } from '@/lib/pm/task-status';
import { onTaskChanged } from '@/lib/pm/task-events';

export async function POST(req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  if (!requireServiceAuth(req)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { taskId } = await params;
  const { completedByUserId } = await req.json().catch(() => ({}));
  const [existing] = await db.select().from(tasks).where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt)));
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  // The task's own orgId is the source of truth here (there's no caller
  // orgId to cross-check against) — but completedByUserId is still a
  // caller-supplied id, and nothing verified it named a user in that org.
  if (completedByUserId) {
    const [u] = await db.select({ id: users.id }).from(users)
      .where(and(eq(users.id, completedByUserId), eq(users.orgId, existing.orgId))).limit(1);
    if (!u) return NextResponse.json({ error: 'completedByUserId does not belong to this task\'s org' }, { status: 400 });
  }
  if (existing.status === 'completed') return NextResponse.json({ success: true, task: existing });
  const actorId: string | null = completedByUserId || null;
  const [task] = await db.transaction(async (tx) => {
    const [t] = await tx.update(tasks).set({ ...statusPatch('completed', existing.status, actorId), updatedAt: new Date() })
      .where(and(eq(tasks.id, taskId), eq(tasks.orgId, existing.orgId))).returning();
    // Activity needs a person; without one the task's creator stands in.
    await logActivity({ taskId, projectId: existing.projectId, orgId: existing.orgId, userId: actorId ?? existing.createdBy, action: 'completed', oldValue: existing.status, newValue: 'completed' }, tx);
    return [t];
  });
  dispatchEvent({ eventType: 'task.completed', orgId: existing.orgId, projectId: existing.projectId, taskId, triggeredBy: actorId ?? undefined, data: { title: existing.title } });
  await onTaskChanged(existing, task, { actorId });
  return NextResponse.json({ success: true, task });
}
