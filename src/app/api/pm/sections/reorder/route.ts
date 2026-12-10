import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { sections } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { requireTaskWriteForSection } from '@/lib/pm/access';
import { eq, and } from 'drizzle-orm';

export async function POST(req: NextRequest) {
  const user = await requireUser();
  const { updates } = (await req.json().catch(() => ({}))) as { updates?: Array<{ id: string; position: number }> };
  if (!Array.isArray(updates)) return NextResponse.json({ error: 'updates required' }, { status: 400 });
  for (const id of new Set(updates.map((u) => u.id))) {
    const denied = await requireTaskWriteForSection(user, id);
    if (denied) return denied;
  }
  await Promise.all(updates.map(({ id, position }) =>
    db.update(sections).set({ position, updatedAt: new Date() })
      .where(and(eq(sections.id, id), eq(sections.orgId, user.orgId)))
  ));
  return NextResponse.json({ success: true });
}
