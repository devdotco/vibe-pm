import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { automations } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { requireProjectManage } from '@/lib/pm/access';
import { eq, and } from 'drizzle-orm';

export async function PATCH(_req: NextRequest, { params }: { params: Promise<{ autoId: string }> }) {
  const user = await requireUser();
  const { autoId } = await params;
  const [current] = await db.select().from(automations)
    .where(and(eq(automations.id, autoId), eq(automations.orgId, user.orgId)));
  if (!current) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const denied = await requireProjectManage(user, current.projectId);
  if (denied) return denied;
  const [auto] = await db.update(automations).set({ isEnabled: !current.isEnabled })
    .where(and(eq(automations.id, autoId), eq(automations.orgId, user.orgId))).returning();
  return NextResponse.json({ automation: auto });
}
