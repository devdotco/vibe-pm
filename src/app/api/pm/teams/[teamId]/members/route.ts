import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { teamMembers, teams, users } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { eq, and, asc } from 'drizzle-orm';
import { z } from 'zod';
import { validate } from '@/lib/validate';

const AddMemberSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(['member', 'admin', 'owner']).default('member'),
});

/**
 * The membership row plus the person's name, email and avatar, so the
 * Workspaces screens show people rather than user ids. A left join: a member
 * whose user row is gone still lists (with null name/email) instead of
 * vanishing from the count.
 */
async function membersWithPeople(teamId: string, orgId: string, userId?: string) {
  const rows = await db
    .select({ member: teamMembers, name: users.name, email: users.email, avatarUrl: users.avatarUrl })
    .from(teamMembers)
    .leftJoin(users, and(eq(users.id, teamMembers.userId), eq(users.orgId, orgId)))
    .where(and(
      eq(teamMembers.teamId, teamId),
      eq(teamMembers.orgId, orgId),
      userId ? eq(teamMembers.userId, userId) : undefined,
    ))
    .orderBy(asc(teamMembers.joinedAt));
  return rows.map(r => ({ ...r.member, name: r.name, email: r.email, avatarUrl: r.avatarUrl }));
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ teamId: string }> }) {
  const user = await requireUser();
  const { teamId } = await params;
  return NextResponse.json({ members: await membersWithPeople(teamId, user.orgId) });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ teamId: string }> }) {
  const user = await requireUser();
  const { teamId } = await params;
  const parsed = validate(AddMemberSchema, await req.json().catch(() => null));
  if (!parsed.success) return parsed.response;
  const { userId, role } = parsed.data;

  /*
   * teamId came from the URL and userId from the body with neither checked
   * against this org — a caller could self-grant membership on any team id,
   * or add any user id as a "member," while the row itself carried their own
   * orgId. That row then fed the unscoped teams/route.ts join (fixed
   * alongside this), leaking the foreign team's name into the caller's own
   * team list.
   */
  const [team] = await db.select({ id: teams.id }).from(teams)
    .where(and(eq(teams.id, teamId), eq(teams.orgId, user.orgId))).limit(1);
  if (!team) return NextResponse.json({ error: 'Team not found' }, { status: 404 });

  const [targetUser] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.id, userId), eq(users.orgId, user.orgId))).limit(1);
  if (!targetUser) return NextResponse.json({ error: 'User not found' }, { status: 404 });

  const inserted = await db.insert(teamMembers)
    .values({ teamId, orgId: user.orgId, userId, role })
    .onConflictDoNothing({ target: [teamMembers.teamId, teamMembers.userId] })
    .returning({ id: teamMembers.id });
  if (inserted.length === 0) return NextResponse.json({ error: 'Already a member of this workspace' }, { status: 409 });
  const [member] = await membersWithPeople(teamId, user.orgId, userId);
  return NextResponse.json({ member }, { status: 201 });
}
