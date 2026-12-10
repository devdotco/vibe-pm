import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { automations, projects } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { requireProjectManage } from '@/lib/pm/access';
import { CreateAutomationSchema } from '@/lib/pm/automations';
import { checkAutomationRefs } from '@/lib/pm/automation-refs';
import { validate } from '@/lib/validate';
import { eq, and, asc } from 'drizzle-orm';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  const user = await requireUser();
  const { projectId } = await params;
  const rows = await db.select().from(automations)
    .where(and(eq(automations.projectId, projectId), eq(automations.orgId, user.orgId)))
    .orderBy(asc(automations.createdAt));
  return NextResponse.json({ automations: rows });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  const user = await requireUser();
  const { projectId } = await params;
  /*
   * projectId came straight from the URL with no check it belonged to this
   * org. That let an attacker plant an automation — say, actionType
   * 'assign_user' with their own userId as the param — on ANOTHER tenant's
   * project id while stamping it with their own orgId. The engine
   * (lib/pm/automations) also filters by org, as the second half of that fix.
   */
  const [project] = await db.select({ id: projects.id }).from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.orgId, user.orgId))).limit(1);
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  const denied = await requireProjectManage(user, projectId);
  if (denied) return denied;

  // The body used to go straight into the insert, unvalidated.
  const v = validate(CreateAutomationSchema, await req.json().catch(() => null));
  if (!v.success) return v.response;
  const refError = await checkAutomationRefs(user.orgId, projectId, v.data.actionType, v.data.actionParams ?? null);
  if (refError) return NextResponse.json({ error: refError }, { status: 400 });

  const { name, triggerType, triggerConditions, actionType, actionParams } = v.data;
  const [automation] = await db.insert(automations).values({
    projectId, orgId: user.orgId, name, triggerType, triggerConditions: triggerConditions ?? {},
    actionType, actionParams: actionParams ?? {}, createdBy: user.id,
  }).returning();
  return NextResponse.json({ automation }, { status: 201 });
}
