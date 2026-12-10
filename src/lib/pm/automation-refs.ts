import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { sections, users } from "@/lib/db/schema";

/**
 * The ids a rule names must be this org's (and, for a section, this
 * project's). Returns an error message, or null when they check out.
 */
export async function checkAutomationRefs(
  orgId: string,
  projectId: string,
  actionType: string,
  actionParams: Record<string, unknown> | null,
): Promise<string | null> {
  const p = actionParams ?? {};
  if (actionType === "assign_user") {
    const [u] = await db.select({ id: users.id }).from(users)
      .where(and(eq(users.id, String(p.userId)), eq(users.orgId, orgId))).limit(1);
    if (!u) return "That person is not in this workspace";
  }
  if (actionType === "move_section") {
    const [s] = await db.select({ id: sections.id }).from(sections)
      .where(and(eq(sections.id, String(p.sectionId)), eq(sections.projectId, projectId), eq(sections.orgId, orgId))).limit(1);
    if (!s) return "That section is not in this project";
  }
  return null;
}
