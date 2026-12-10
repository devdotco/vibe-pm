import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { projectMembers } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { requireProjectManage } from '@/lib/pm/access';
import { eq, and } from 'drizzle-orm';

const PROJECT_ROLES = ['viewer', 'editor', 'admin', 'owner'];

/** Change a member's role. Owners and admins only (org admins always). */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ projectId: string; uid: string }> }) {
  const user = await requireUser();
  const { projectId, uid } = await params;
  const denied = await requireProjectManage(user, projectId);
  if (denied) return denied;
  const { role } = (await req.json().catch(() => ({}))) as { role?: string };
  if (!role || !PROJECT_ROLES.includes(role)) return NextResponse.json({ error: 'Invalid role' }, { status: 400 });
  const [member] = await db.update(projectMembers).set({ role })
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, uid), eq(projectMembers.orgId, user.orgId)))
    .returning();
  if (!member) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  return NextResponse.json({ member });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ projectId: string; uid: string }> }) {
  const user = await requireUser();
  const { projectId, uid } = await params;
  const denied = await requireProjectManage(user, projectId);
  if (denied) return denied;
  await db.delete(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, uid), eq(projectMembers.orgId, user.orgId)));
  return NextResponse.json({ success: true });
}
