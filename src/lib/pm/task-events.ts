import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { tasks, type Automation, type Task } from "@/lib/db/schema";
import { runAutomations, snapshot, type AutomationContext, type AutomationRunResult } from "@/lib/pm/automations";
import { notifyAssigned, notifyCompleted, notifyCreated } from "@/lib/pm/notifications";

/*
 * What happens after a task is created or changed, in one place, so every
 * path — the app, the board, bulk edits, imports, forms, the service API and
 * the chat webhook — produces the same notifications and runs the same
 * automations. Both never throw.
 */

type TaskRow = Pick<Task, "id" | "orgId" | "projectId" | "title" | "status" | "assigneeId" | "labels" | "sectionId" | "createdBy">;

export async function onTaskCreated(
  task: TaskRow,
  ctx: AutomationContext,
  assigneeIds: string[] = task.assigneeId ? [task.assigneeId] : [],
  preloaded?: Automation[],
): Promise<AutomationRunResult> {
  try {
    await notifyCreated(task, ctx.actorId, assigneeIds);
  } catch { /* best-effort */ }
  return runAutomations({ kind: "created", task: snapshot(task), assigneeIds }, ctx, preloaded);
}

export async function onTaskChanged(
  before: TaskRow,
  after: TaskRow,
  ctx: AutomationContext,
  opts: { assigneesAdded?: string[] } = {},
  preloaded?: Automation[],
): Promise<AutomationRunResult> {
  try {
    if (after.status === "completed" && before.status !== "completed") await notifyCompleted(after, ctx.actorId);
    if (opts.assigneesAdded?.length) await notifyAssigned(after, ctx.actorId, opts.assigneesAdded);
  } catch { /* best-effort */ }
  return runAutomations(
    { kind: "updated", before: snapshot(before), after: snapshot(after), assigneesAdded: opts.assigneesAdded },
    ctx,
    preloaded,
  );
}

/** Re-read a task after automations may have changed it. */
export async function reloadTask(taskId: string, orgId: string): Promise<Task | undefined> {
  const [t] = await db.select().from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.orgId, orgId))).limit(1);
  return t;
}
