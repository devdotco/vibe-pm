import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { projectChannelLinks } from "@/lib/db/schema";
import { requireUser } from "@/lib/auth/session";
import { requireProjectManage } from "@/lib/pm/access";
import { eq, and } from "drizzle-orm";

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ projectId: string; linkId: string }> }
) {
  const user = await requireUser();
  const { projectId, linkId } = await params;
  const denied = await requireProjectManage(user, projectId);
  if (denied) return denied;
  await db
    .delete(projectChannelLinks)
    .where(
      and(
        eq(projectChannelLinks.id, linkId),
        eq(projectChannelLinks.projectId, projectId),
        eq(projectChannelLinks.orgId, user.orgId)
      )
    );
  return NextResponse.json({ success: true });
}
