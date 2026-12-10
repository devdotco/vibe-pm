import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { milestones } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { dispatchEvent } from '@/lib/webhooks/dispatcher';
import { eq, and } from 'drizzle-orm';
import { requireTaskWrite } from '@/lib/pm/access';
import { notifyMilestoneReached } from '@/lib/pm/notifications';

/** One word for "not reached yet" — new milestones are created 'upcoming'. */
const MILESTONE_OPEN_STATUS = 'upcoming';

async function guard(user: { id: string; orgId: string; shellRole: string | null }, milestoneId: string) {
  const [m] = await db.select({ projectId: milestones.projectId, status: milestones.status }).from(milestones)
    .where(and(eq(milestones.id, milestoneId), eq(milestones.orgId, user.orgId))).limit(1);
  if (!m) return { res: NextResponse.json({ error: 'Not found' }, { status: 404 }) };
  const denied = await requireTaskWrite(user, m.projectId);
  return denied ? { res: denied } : { milestone: m };
}

// POST → mark reached; DELETE → unmark reached
export async function POST(_req: NextRequest, { params }: { params: Promise<{ milestoneId: string }> }) {
  const user = await requireUser();
  const { milestoneId } = await params;
  const g = await guard(user, milestoneId);
  if (g.res) return g.res;
  const wasReached = g.milestone.status === 'reached';
  const [milestone] = await db.update(milestones)
    .set({ status: 'reached', reachedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(milestones.id, milestoneId), eq(milestones.orgId, user.orgId)))
    .returning();
  if (!milestone) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!wasReached) {
    dispatchEvent({ eventType: 'milestone.reached', orgId: user.orgId, projectId: milestone.projectId, milestoneId, triggeredBy: user.id, data: { title: milestone.title } });
    await notifyMilestoneReached(user.orgId, milestone.projectId, user.id);
  }
  return NextResponse.json({ milestone });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ milestoneId: string }> }) {
  const user = await requireUser();
  const { milestoneId } = await params;
  const g = await guard(user, milestoneId);
  if (g.res) return g.res;
  const [milestone] = await db.update(milestones)
    .set({ status: MILESTONE_OPEN_STATUS, reachedAt: null, updatedAt: new Date() })
    .where(and(eq(milestones.id, milestoneId), eq(milestones.orgId, user.orgId)))
    .returning();
  if (!milestone) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ milestone });
}
