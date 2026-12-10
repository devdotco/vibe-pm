import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { taskDependencies } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { requireTaskWriteForTask } from '@/lib/pm/access';
import { eq, and } from 'drizzle-orm';

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ taskId: string; did: string }> }) {
  const user = await requireUser();
  const { taskId, did } = await params;
  const denied = await requireTaskWriteForTask(user, taskId);
  if (denied) return denied;
  await db.delete(taskDependencies).where(and(eq(taskDependencies.id, did), eq(taskDependencies.taskId, taskId), eq(taskDependencies.orgId, user.orgId)));
  return NextResponse.json({ success: true });
}
