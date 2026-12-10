import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { projects, projectMembers, teams } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { isOrgAdmin } from '@/lib/auth/roles';
import { and, asc, eq, ne, inArray, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { validate } from '@/lib/validate';

/*
 * A workspace's projects, and the projects that could be moved into it.
 *
 * Everything is org-scoped twice: the team must be in the caller's org, and
 * so must every project read or moved. Which projects a person may see or
 * move follows the Projects list — the ones they are a member of — except an
 * org admin, who may file any of the org's projects.
 *
 * Its own route rather than PATCH /projects/[id] { teamId }: that endpoint
 * does not check the team id belongs to the caller's org.
 */

async function loadTeam(teamId: string, orgId: string) {
  const [team] = await db.select({ id: teams.id }).from(teams)
    .where(and(eq(teams.id, teamId), eq(teams.orgId, orgId))).limit(1);
  return team ?? null;
}

function visibleTo(user: { id: string; orgId: string; shellRole: string | null }): SQL | undefined {
  if (isOrgAdmin(user)) return undefined;
  return inArray(
    projects.id,
    db.select({ id: projectMembers.projectId }).from(projectMembers)
      .where(and(eq(projectMembers.userId, user.id), eq(projectMembers.orgId, user.orgId))),
  );
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ teamId: string }> }) {
  const user = await requireUser();
  const { teamId } = await params;
  if (!(await loadTeam(teamId, user.orgId))) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const rows = await db.select().from(projects)
    .where(and(eq(projects.orgId, user.orgId), ne(projects.status, 'archived'), visibleTo(user)))
    .orderBy(asc(projects.name));

  return NextResponse.json({
    projects: rows.filter(p => p.teamId === teamId),
    available: rows.filter(p => p.teamId !== teamId),
  }, { headers: { 'Cache-Control': 'no-store' } });
}

const MoveSchema = z.object({ projectId: z.string().uuid() });

/** Move an existing project into this workspace. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ teamId: string }> }) {
  const user = await requireUser();
  const { teamId } = await params;
  const parsed = validate(MoveSchema, await req.json().catch(() => null));
  if (!parsed.success) return parsed.response;
  if (!(await loadTeam(teamId, user.orgId))) return NextResponse.json({ error: 'Workspace not found' }, { status: 404 });

  const [project] = await db.update(projects)
    .set({ teamId, updatedAt: new Date() })
    .where(and(
      eq(projects.id, parsed.data.projectId),
      eq(projects.orgId, user.orgId),
      visibleTo(user),
    ))
    .returning();
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  return NextResponse.json({ project });
}

/** Take a project out of this workspace (it stays, under "Other projects"). */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ teamId: string }> }) {
  const user = await requireUser();
  const { teamId } = await params;
  const projectId = req.nextUrl.searchParams.get('projectId') ?? '';
  const parsed = MoveSchema.safeParse({ projectId });
  if (!parsed.success) return NextResponse.json({ error: 'projectId required' }, { status: 400 });
  if (!(await loadTeam(teamId, user.orgId))) return NextResponse.json({ error: 'Workspace not found' }, { status: 404 });

  const [project] = await db.update(projects)
    .set({ teamId: null, updatedAt: new Date() })
    .where(and(
      eq(projects.id, projectId),
      eq(projects.orgId, user.orgId),
      eq(projects.teamId, teamId),
      visibleTo(user),
    ))
    .returning();
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 });
  return NextResponse.json({ project });
}
