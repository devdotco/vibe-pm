import { and, eq, gte, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { pmNotifications, projectMembers, projects, taskWatchers } from "@/lib/db/schema";

/*
 * The Inbox's notifications, created where the thing happens.
 *
 * The Inbox has labels for task.created / task.completed / task.assigned /
 * milestone.reached, but nothing ever wrote them. Every helper here is
 * best-effort (a failed notification never fails the write that caused it)
 * and de-duplicated: a person never gets a second UNREAD notification of the
 * same kind for the same task (or, for a milestone, the same project within
 * the hour), so a double-click or a retried request does not stack them.
 */

export type NotificationType =
  | "task.assigned"
  | "task.completed"
  | "task.created"
  | "task.overdue"
  | "milestone.reached"
  | "automation.notify";

// ── Pure recipient rules (unit-tested) ────────────────────────────────────────

const uniq = (ids: Array<string | null | undefined>) => [...new Set(ids.filter((x): x is string => !!x))];

/** Assigned: the assignee, never when they assigned themselves. */
export function assignedRecipients(actorId: string | null, assigneeIds: string[]): string[] {
  return uniq(assigneeIds).filter((id) => id !== actorId);
}

/** Completed: the creator and the watchers, except whoever completed it. */
export function completedRecipients(actorId: string | null, creatorId: string | null, watcherIds: string[]): string[] {
  return uniq([creatorId, ...watcherIds]).filter((id) => id !== actorId);
}

/**
 * Created: only the project's owners, and only when someone else created it.
 * Assignees of a new task get `task.assigned` instead, so they are excluded
 * here rather than told twice.
 */
export function createdRecipients(actorId: string | null, ownerIds: string[], assigneeIds: string[]): string[] {
  return uniq(ownerIds).filter((id) => id !== actorId && !assigneeIds.includes(id));
}

/** Milestone reached: every project member except whoever marked it. */
export function milestoneRecipients(actorId: string | null, memberIds: string[]): string[] {
  return uniq(memberIds).filter((id) => id !== actorId);
}

// ── Writing ───────────────────────────────────────────────────────────────────

export async function createNotifications(input: {
  orgId: string;
  type: NotificationType;
  userIds: string[];
  taskId?: string | null;
  projectId?: string | null;
  actorId?: string | null;
}): Promise<number> {
  const userIds = uniq(input.userIds);
  if (!userIds.length) return 0;
  try {
    const dupConditions = [
      eq(pmNotifications.orgId, input.orgId),
      eq(pmNotifications.type, input.type),
      eq(pmNotifications.isRead, false),
      inArray(pmNotifications.userId, userIds),
    ];
    if (input.taskId) {
      dupConditions.push(eq(pmNotifications.taskId, input.taskId));
    } else {
      dupConditions.push(isNull(pmNotifications.taskId));
      if (input.projectId) dupConditions.push(eq(pmNotifications.projectId, input.projectId));
      dupConditions.push(gte(pmNotifications.createdAt, new Date(Date.now() - 60 * 60 * 1000)));
    }
    const existing = await db.select({ userId: pmNotifications.userId }).from(pmNotifications).where(and(...dupConditions));
    const already = new Set(existing.map((e) => e.userId));
    const fresh = userIds.filter((id) => !already.has(id));
    if (!fresh.length) return 0;
    await db.insert(pmNotifications).values(fresh.map((userId) => ({
      userId,
      orgId: input.orgId,
      type: input.type,
      taskId: input.taskId ?? null,
      projectId: input.projectId ?? null,
      triggeredByUserId: input.actorId ?? null,
    })));
    return fresh.length;
  } catch (err) {
    console.warn("[notifications] failed:", (err as Error).message);
    return 0;
  }
}

async function projectMemberIds(orgId: string, projectId: string, roles?: string[]): Promise<string[]> {
  const conds = [eq(projectMembers.projectId, projectId), eq(projectMembers.orgId, orgId)];
  if (roles) conds.push(inArray(projectMembers.role, roles));
  const rows = await db.select({ userId: projectMembers.userId }).from(projectMembers).where(and(...conds));
  return rows.map((r) => r.userId);
}

type TaskRef = { id: string; orgId: string; projectId: string; createdBy: string | null };

export async function notifyAssigned(task: TaskRef, actorId: string | null, assigneeIds: string[]): Promise<void> {
  await createNotifications({
    orgId: task.orgId, type: "task.assigned", taskId: task.id, projectId: task.projectId, actorId,
    userIds: assignedRecipients(actorId, assigneeIds),
  });
}

export async function notifyCompleted(task: TaskRef, actorId: string | null): Promise<void> {
  try {
    const watchers = await db.select({ userId: taskWatchers.userId }).from(taskWatchers)
      .where(and(eq(taskWatchers.taskId, task.id), eq(taskWatchers.orgId, task.orgId)));
    await createNotifications({
      orgId: task.orgId, type: "task.completed", taskId: task.id, projectId: task.projectId, actorId,
      userIds: completedRecipients(actorId, task.createdBy, watchers.map((w) => w.userId)),
    });
  } catch (err) {
    console.warn("[notifications] completed failed:", (err as Error).message);
  }
}

/** A new task: assignees hear `task.assigned`; the project's owners hear `task.created`. */
export async function notifyCreated(task: TaskRef, actorId: string | null, assigneeIds: string[]): Promise<void> {
  try {
    await notifyAssigned(task, actorId, assigneeIds);
    const [project] = await db.select({ createdBy: projects.createdBy }).from(projects)
      .where(and(eq(projects.id, task.projectId), eq(projects.orgId, task.orgId))).limit(1);
    const owners = await projectMemberIds(task.orgId, task.projectId, ["owner"]);
    if (project) owners.push(project.createdBy);
    await createNotifications({
      orgId: task.orgId, type: "task.created", taskId: task.id, projectId: task.projectId, actorId,
      userIds: createdRecipients(actorId, owners, assigneeIds),
    });
  } catch (err) {
    console.warn("[notifications] created failed:", (err as Error).message);
  }
}

export async function notifyMilestoneReached(orgId: string, projectId: string, actorId: string | null): Promise<void> {
  try {
    const members = await projectMemberIds(orgId, projectId);
    await createNotifications({
      orgId, type: "milestone.reached", projectId, actorId,
      userIds: milestoneRecipients(actorId, members),
    });
  } catch (err) {
    console.warn("[notifications] milestone failed:", (err as Error).message);
  }
}

export async function notifyProjectMembers(input: {
  orgId: string; projectId: string; taskId?: string | null; actorId?: string | null; type: NotificationType;
}): Promise<number> {
  const members = await projectMemberIds(input.orgId, input.projectId);
  return createNotifications({ ...input, userIds: members });
}
