import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { projectSettings } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { validate, UpdateProjectSettingsSchema } from '@/lib/validate';
import { requireProjectManage, requireTaskWrite } from '@/lib/pm/access';
import { eq, and } from 'drizzle-orm';

export async function GET(_req: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  const user = await requireUser();
  const { projectId } = await params;
  const [settings] = await db.select().from(projectSettings)
    .where(and(eq(projectSettings.projectId, projectId), eq(projectSettings.orgId, user.orgId)));
  return NextResponse.json({ settings: settings ?? null });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  const user = await requireUser();
  const { projectId } = await params;
  const parsed = validate(UpdateProjectSettingsSchema, await req.json().catch(() => null));
  if (!parsed.success) return parsed.response;
  // Custom field columns are part of how the list looks, not project
  // administration, so anyone who can edit tasks may add one; channel and
  // notification settings stay with owners and admins.
  const adminKeys = Object.keys(parsed.data).filter((k) => k !== 'customFields');
  const denied = adminKeys.length > 0
    ? await requireProjectManage(user, projectId)
    : await requireTaskWrite(user, projectId);
  if (denied) return denied;
  // Upsert: projects made before project_settings existed have no row, and
  // their settings screen used to 404 on every save.
  const [settings] = await db.insert(projectSettings)
    .values({ projectId, orgId: user.orgId, ...parsed.data })
    .onConflictDoUpdate({
      target: projectSettings.projectId,
      set: { ...parsed.data, updatedAt: new Date() },
      setWhere: eq(projectSettings.orgId, user.orgId),
    })
    .returning();
  if (!settings) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ settings });
}
