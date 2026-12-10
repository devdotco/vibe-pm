import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { projectMembers, projects, sections, tasks, type User } from "@/lib/db/schema";
import { isOrgAdmin } from "@/lib/auth/roles";

/*
 * Project roles, enforced.
 *
 * `project_members.role` (viewer | editor | admin | owner) was stored and never
 * read. The rules, deliberately conservative so nobody who works today is
 * locked out tomorrow:
 *
 *   - Organization admins (shell_role WORKSPACE_ADMIN / SUPER_ADMIN, or the
 *     legacy ENTITY_ADMIN / PLATFORM_ADMIN) can do anything, member or not.
 *   - The project's creator counts as its owner even without a member row.
 *   - owner / admin: change tasks, settings and members.
 *   - editor: change tasks, not settings or members.
 *   - viewer: read only.
 *   - Anyone in the org with NO member row keeps what they had before roles
 *     existed for tasks (public projects, people working from My Tasks), but
 *     cannot change settings or members.
 */

export type ProjectRole = "owner" | "admin" | "editor" | "viewer";

export interface ProjectPermissions {
  role: ProjectRole | null;
  canEditTasks: boolean;
  canManage: boolean;
}

export function projectPermissions(input: {
  memberRole: string | null | undefined;
  orgAdmin: boolean;
  isCreator?: boolean;
}): ProjectPermissions {
  const role = (["owner", "admin", "editor", "viewer"] as const).find((r) => r === input.memberRole) ?? null;
  if (input.orgAdmin) return { role, canEditTasks: true, canManage: true };
  if (input.isCreator || role === "owner" || role === "admin") return { role: role ?? "owner", canEditTasks: true, canManage: true };
  if (role === "viewer") return { role, canEditTasks: false, canManage: false };
  // editor, or no membership row at all
  return { role, canEditTasks: true, canManage: false };
}

type AccessUser = Pick<User, "id" | "orgId" | "shellRole">;

/** The caller's permissions on a project in their org, or null if it is not theirs to see. */
export async function getProjectAccess(user: AccessUser, projectId: string): Promise<ProjectPermissions | null> {
  const [row] = await db
    .select({ createdBy: projects.createdBy, role: projectMembers.role })
    .from(projects)
    .leftJoin(projectMembers, and(
      eq(projectMembers.projectId, projects.id),
      eq(projectMembers.userId, user.id),
      eq(projectMembers.orgId, user.orgId),
    ))
    .where(and(eq(projects.id, projectId), eq(projects.orgId, user.orgId)))
    .limit(1);
  if (!row) return null;
  return projectPermissions({ memberRole: row.role, orgAdmin: isOrgAdmin(user), isCreator: row.createdBy === user.id });
}

function deny(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 403 });
}

/** null when the caller may change tasks in this project; otherwise the response to send. */
export async function requireTaskWrite(user: AccessUser, projectId: string): Promise<NextResponse | null> {
  const access = await getProjectAccess(user, projectId);
  if (!access) return NextResponse.json({ error: "Project not found" }, { status: 404 });
  return access.canEditTasks ? null : deny("You have view-only access to this project");
}

/** Same, starting from a task id. */
export async function requireTaskWriteForTask(user: AccessUser, taskId: string): Promise<NextResponse | null> {
  const [t] = await db.select({ projectId: tasks.projectId }).from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId))).limit(1);
  if (!t) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return requireTaskWrite(user, t.projectId);
}

/** Same, starting from a section id. */
export async function requireTaskWriteForSection(user: AccessUser, sectionId: string): Promise<NextResponse | null> {
  const [s] = await db.select({ projectId: sections.projectId }).from(sections)
    .where(and(eq(sections.id, sectionId), eq(sections.orgId, user.orgId))).limit(1);
  if (!s) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return requireTaskWrite(user, s.projectId);
}

/** null when the caller may change this project's settings and members. */
export async function requireProjectManage(user: AccessUser, projectId: string): Promise<NextResponse | null> {
  const access = await getProjectAccess(user, projectId);
  if (!access) return NextResponse.json({ error: "Project not found" }, { status: 404 });
  return access.canManage ? null : deny("Only the project's owners and admins can change this");
}
