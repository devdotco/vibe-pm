import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { goals, teams } from '@/lib/db/schema';
import { validate, CreateGoalSchema } from '@/lib/validate';
import { requireUser } from '@/lib/auth/session';
import { eq, and } from 'drizzle-orm';

export async function GET() {
  const user = await requireUser();
  const rows = await db.select().from(goals).where(eq(goals.orgId, user.orgId));
  return NextResponse.json({ goals: rows });
}

export async function POST(req: NextRequest) {
  const user = await requireUser();
  // Validated so the stored progress type is one the Goals screen can edit
  // (it used to be written verbatim from the body).
  const parsed = validate(CreateGoalSchema, await req.json().catch(() => null));
  if (!parsed.success) return parsed.response;
  const { title, description, dueDate, teamId, progressType, targetValue } = parsed.data;
  // teamId came straight from the body with no check that it belonged to
  // this org.
  if (teamId) {
    const [team] = await db.select({ id: teams.id }).from(teams)
      .where(and(eq(teams.id, teamId), eq(teams.orgId, user.orgId))).limit(1);
    if (!team) return NextResponse.json({ error: 'Team not found' }, { status: 400 });
  }
  const [goal] = await db.insert(goals).values({
    orgId: user.orgId, title, description, dueDate, teamId,
    ownerId: user.id, progressType, targetValue,
  }).returning();
  return NextResponse.json({ goal }, { status: 201 });
}
