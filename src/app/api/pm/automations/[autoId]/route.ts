import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { automations } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { validate, UpdateAutomationSchema } from '@/lib/validate';
import { requireProjectManage } from '@/lib/pm/access';
import { CreateAutomationSchema } from '@/lib/pm/automations';
import { checkAutomationRefs } from '@/lib/pm/automation-refs';
import { eq, and } from 'drizzle-orm';

// `.set(body)` wrote the request straight through — projectId/orgId/id/
// createdBy/runCount/lastRunAt included. The merged result is now checked
// with the same rules as a new automation.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ autoId: string }> }) {
  const user = await requireUser();
  const { autoId } = await params;
  const parsed = validate(UpdateAutomationSchema, await req.json().catch(() => null));
  if (!parsed.success) return parsed.response;
  const [current] = await db.select().from(automations)
    .where(and(eq(automations.id, autoId), eq(automations.orgId, user.orgId))).limit(1);
  if (!current) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const denied = await requireProjectManage(user, current.projectId);
  if (denied) return denied;

  const { isEnabled, ...rest } = parsed.data;
  const merged = validate(CreateAutomationSchema, {
    name: current.name, triggerType: current.triggerType, triggerConditions: current.triggerConditions,
    actionType: current.actionType, actionParams: current.actionParams, ...rest,
  });
  if (!merged.success) return merged.response;
  const refError = await checkAutomationRefs(user.orgId, current.projectId, merged.data.actionType, merged.data.actionParams ?? null);
  if (refError) return NextResponse.json({ error: refError }, { status: 400 });

  const [auto] = await db.update(automations).set({
    name: merged.data.name, triggerType: merged.data.triggerType, triggerConditions: merged.data.triggerConditions ?? {},
    actionType: merged.data.actionType, actionParams: merged.data.actionParams ?? {},
    ...(isEnabled !== undefined ? { isEnabled } : {}),
  }).where(and(eq(automations.id, autoId), eq(automations.orgId, user.orgId))).returning();
  return NextResponse.json({ automation: auto });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ autoId: string }> }) {
  const user = await requireUser();
  const { autoId } = await params;
  const [current] = await db.select({ projectId: automations.projectId }).from(automations)
    .where(and(eq(automations.id, autoId), eq(automations.orgId, user.orgId))).limit(1);
  if (!current) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const denied = await requireProjectManage(user, current.projectId);
  if (denied) return denied;
  await db.delete(automations).where(and(eq(automations.id, autoId), eq(automations.orgId, user.orgId)));
  return NextResponse.json({ success: true });
}
