import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { automations, projectChannelLinks, projectSettings, projects, sections, tasks, users, type Automation } from "@/lib/db/schema";
import { logActivity } from "@/lib/activity";
import { dispatchEvent, type PmEventType } from "@/lib/webhooks/dispatcher";
import { fireProjectWebhooks, type WebhookEvent } from "@/lib/webhooks";
import { addAssignee } from "@/lib/pm/assignees";
import { notifyAssigned, notifyCompleted, notifyProjectMembers } from "@/lib/pm/notifications";
import { TASK_STATUSES, statusPatch } from "@/lib/pm/task-status";

/*
 * The automation engine — one function, called from every path that can fire
 * a trigger.
 *
 * It used to live inline in PATCH /tasks/[taskId], which meant the rules the
 * settings screen offered mostly never ran: "task created" fired from no
 * create path, "task overdue" from nothing, and "task completed" only when
 * completion came through PATCH — not the checkbox, which posts to /complete.
 * "Notify channel" was accepted and did nothing.
 *
 * Actions run once per event and never re-trigger other rules, so two rules
 * cannot ping-pong a task between statuses.
 */

export const AUTOMATION_TRIGGERS = ["task.created", "task.completed", "task.overdue", "task.assigned", "status.changed"] as const;
export const AUTOMATION_ACTIONS = ["notify_channel", "assign_user", "change_status", "add_label", "move_section"] as const;
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];
export type AutomationActionType = (typeof AUTOMATION_ACTIONS)[number];

const statusEnum = z.enum(TASK_STATUSES);

/** POST /projects/[id]/automations body. Params are checked per action. */
export const CreateAutomationSchema = z.object({
  name: z.string().trim().min(1).max(200),
  triggerType: z.enum(AUTOMATION_TRIGGERS),
  triggerConditions: z.object({ value: statusEnum.optional() }).nullable().optional(),
  actionType: z.enum(AUTOMATION_ACTIONS),
  actionParams: z.record(z.string(), z.unknown()).nullable().optional(),
}).superRefine((v, ctx) => {
  const p = (v.actionParams ?? {}) as Record<string, unknown>;
  const need = (key: string, schema: z.ZodTypeAny, message: string) => {
    if (!schema.safeParse(p[key]).success) ctx.addIssue({ code: "custom", path: ["actionParams", key], message });
  };
  if (v.actionType === "assign_user") need("userId", z.string().uuid(), "Choose a person to assign");
  if (v.actionType === "change_status") need("status", statusEnum, "Choose a valid status");
  if (v.actionType === "add_label") need("label", z.string().trim().min(1).max(50), "Enter a label");
  if (v.actionType === "move_section") need("sectionId", z.string().uuid(), "Choose a section");
  if (v.actionType === "notify_channel" && p.message !== undefined) need("message", z.string().max(500), "Message is too long");
});
export type CreateAutomationInput = z.infer<typeof CreateAutomationSchema>;

// ── Events ────────────────────────────────────────────────────────────────────

export interface TaskSnapshot {
  id: string;
  orgId: string;
  projectId: string;
  title: string;
  status: string;
  assigneeId: string | null;
  labels: string[];
  sectionId: string | null;
  createdBy: string | null;
}

export type AutomationEvent =
  | { kind: "created"; task: TaskSnapshot; assigneeIds?: string[] }
  | { kind: "updated"; before: TaskSnapshot; after: TaskSnapshot; assigneesAdded?: string[] }
  | { kind: "overdue"; task: TaskSnapshot };

export function eventTask(event: AutomationEvent): TaskSnapshot {
  return event.kind === "updated" ? event.after : event.task;
}

type RuleLike = Pick<Automation, "triggerType" | "triggerConditions">;

/** Does this rule's trigger fire for this event? */
export function automationMatches(rule: RuleLike, event: AutomationEvent): boolean {
  const cond = (rule.triggerConditions ?? null) as { value?: string } | null;
  switch (rule.triggerType) {
    case "task.created":
      return event.kind === "created";
    case "task.overdue":
      return event.kind === "overdue";
    case "task.completed":
      if (event.kind === "created") return event.task.status === "completed";
      return event.kind === "updated" && event.after.status === "completed" && event.before.status !== "completed";
    case "status.changed":
      if (event.kind !== "updated" || event.before.status === event.after.status) return false;
      return !cond?.value || cond.value === event.after.status;
    case "task.assigned":
      if (event.kind === "created") return (event.assigneeIds?.length ?? 0) > 0 || !!event.task.assigneeId;
      if (event.kind !== "updated") return false;
      if (event.assigneesAdded?.length) return true;
      return !!event.after.assigneeId && event.after.assigneeId !== event.before.assigneeId;
    default:
      return false;
  }
}

export type PlannedAction =
  | { type: "change_status"; status: string }
  | { type: "assign_user"; userId: string }
  | { type: "add_label"; label: string }
  | { type: "move_section"; sectionId: string }
  | { type: "notify_channel"; message: string };

/** What a rule would do to this task, or null when it is a no-op or misconfigured. */
export function planAutomationAction(rule: Pick<Automation, "actionType" | "actionParams" | "name">, task: TaskSnapshot): PlannedAction | null {
  const p = (rule.actionParams ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof p[k] === "string" ? (p[k] as string).trim() : "");
  switch (rule.actionType) {
    case "change_status": {
      const status = str("status");
      if (!statusEnum.safeParse(status).success || status === task.status) return null;
      return { type: "change_status", status };
    }
    case "assign_user": {
      const userId = str("userId");
      return userId ? { type: "assign_user", userId } : null;
    }
    case "add_label": {
      const label = str("label");
      if (!label || task.labels.includes(label)) return null;
      return { type: "add_label", label };
    }
    case "move_section": {
      const sectionId = str("sectionId");
      if (!sectionId || sectionId === task.sectionId) return null;
      return { type: "move_section", sectionId };
    }
    case "notify_channel":
      return { type: "notify_channel", message: str("message") || rule.name };
    default:
      return null;
  }
}

const TRIGGER_TO_PM_EVENT: Record<string, PmEventType> = {
  "task.created": "task.created",
  "task.completed": "task.completed",
  "task.overdue": "task.overdue",
  "task.assigned": "task.assigned",
  "status.changed": "task.updated",
};
const TRIGGER_TO_WEBHOOK: Record<string, WebhookEvent> = {
  "task.created": "task.created",
  "task.completed": "task.completed",
};

// ── Running ───────────────────────────────────────────────────────────────────

export interface AutomationContext {
  /** Who caused the event; null for the cron. */
  actorId: string | null;
  actorName?: string;
}

export interface AutomationRunResult {
  ran: number;
  /** "channel" when posted to a linked channel, "inbox" when members were notified instead. */
  notified: Array<"channel" | "inbox">;
}

/** Load the project's enabled rules once — import and bulk paths reuse the list. */
export async function loadAutomations(orgId: string, projectId: string): Promise<Automation[]> {
  return db.select().from(automations)
    .where(and(eq(automations.projectId, projectId), eq(automations.orgId, orgId), eq(automations.isEnabled, true)));
}

/**
 * Run every matching rule for this event. Never throws: an automation failing
 * must not fail the write that triggered it.
 */
export async function runAutomations(
  event: AutomationEvent,
  ctx: AutomationContext,
  preloaded?: Automation[],
): Promise<AutomationRunResult> {
  const result: AutomationRunResult = { ran: 0, notified: [] };
  const task = { ...eventTask(event) };
  try {
    const rules = preloaded ?? await loadAutomations(task.orgId, task.projectId);
    // Org and project scoped again here, in case a caller passes a stale list.
    const matching = rules.filter((r) => r.orgId === task.orgId && r.projectId === task.projectId && r.isEnabled && automationMatches(r, event));
    for (const rule of matching) {
      try {
        const action = planAutomationAction(rule, task);
        if (action) {
          const outcome = await executeAction(rule, action, task, ctx);
          if (outcome) result.notified.push(outcome);
        }
        await db.update(automations)
          .set({ runCount: (rule.runCount ?? 0) + 1, lastRunAt: new Date() })
          .where(and(eq(automations.id, rule.id), eq(automations.orgId, task.orgId)));
        result.ran++;
      } catch (err) {
        console.warn("[automations] rule failed", rule.id, (err as Error).message);
      }
    }
  } catch (err) {
    console.warn("[automations] load failed:", (err as Error).message);
  }
  return result;
}

async function executeAction(
  rule: Automation,
  action: PlannedAction,
  task: TaskSnapshot,
  ctx: AutomationContext,
): Promise<"channel" | "inbox" | null> {
  const where = and(eq(tasks.id, task.id), eq(tasks.orgId, task.orgId));
  // Activity rows need a user; the cron has none, so the task's creator stands in.
  const activityUser = ctx.actorId ?? task.createdBy;
  const log = (action: string, oldValue?: string | null, newValue?: string | null) =>
    activityUser
      ? logActivity({ taskId: task.id, projectId: task.projectId, orgId: task.orgId, userId: activityUser, action, oldValue, newValue, metadata: { automationId: rule.id, automation: rule.name } })
      : Promise.resolve();

  switch (action.type) {
    case "change_status": {
      const patch = statusPatch(action.status, task.status, ctx.actorId);
      await db.update(tasks).set({ ...patch, updatedAt: new Date() }).where(where);
      await log("status_changed", task.status, action.status);
      const wasCompleted = task.status === "completed";
      task.status = action.status;
      if (action.status === "completed" && !wasCompleted) await notifyCompleted(task, ctx.actorId);
      return null;
    }
    case "assign_user": {
      const [u] = await db.select({ id: users.id }).from(users)
        .where(and(eq(users.id, action.userId), eq(users.orgId, task.orgId), eq(users.status, "active"))).limit(1);
      if (!u) return null;
      const added = await addAssignee(db, { taskId: task.id, orgId: task.orgId, userId: u.id, assignedBy: ctx.actorId });
      if (!task.assigneeId) task.assigneeId = u.id;
      if (added) {
        await log("assigned", null, u.id);
        await notifyAssigned(task, ctx.actorId, [u.id]);
      }
      return null;
    }
    case "add_label": {
      const labels = [...task.labels, action.label];
      await db.update(tasks).set({ labels, updatedAt: new Date() }).where(where);
      await log("label_added", null, action.label);
      task.labels = labels;
      return null;
    }
    case "move_section": {
      const [s] = await db.select({ id: sections.id }).from(sections)
        .where(and(eq(sections.id, action.sectionId), eq(sections.projectId, task.projectId), eq(sections.orgId, task.orgId), eq(sections.isArchived, false)))
        .limit(1);
      if (!s) return null;
      await db.update(tasks).set({ sectionId: s.id, updatedAt: new Date() }).where(where);
      await log("moved", task.sectionId, s.id);
      task.sectionId = s.id;
      return null;
    }
    case "notify_channel":
      return notifyChannel(rule, action.message, task, ctx);
  }
}

/**
 * Post to the project's messaging channel — the settings channel through the
 * webhook outbox, and any channel links directly. With no channel linked at
 * all, notify the project's members in their Inbox instead, so the rule still
 * does something a person can see.
 */
async function notifyChannel(rule: Automation, message: string, task: TaskSnapshot, ctx: AutomationContext): Promise<"channel" | "inbox"> {
  const [settings] = await db.select({ channel: projectSettings.messagingChannelId }).from(projectSettings)
    .where(and(eq(projectSettings.projectId, task.projectId), eq(projectSettings.orgId, task.orgId))).limit(1);
  const links = await db.select({ id: projectChannelLinks.id }).from(projectChannelLinks)
    .where(and(eq(projectChannelLinks.projectId, task.projectId), eq(projectChannelLinks.orgId, task.orgId)));

  if (settings?.channel || links.length) {
    if (settings?.channel) {
      await dispatchEvent({
        eventType: TRIGGER_TO_PM_EVENT[rule.triggerType] ?? "task.updated",
        orgId: task.orgId, projectId: task.projectId, taskId: task.id, triggeredBy: ctx.actorId ?? undefined,
        data: { title: task.title, message, automation: rule.name },
      }, { force: true });
    }
    if (links.length) {
      const [proj] = await db.select({ name: projects.name }).from(projects)
        .where(and(eq(projects.id, task.projectId), eq(projects.orgId, task.orgId))).limit(1);
      await fireProjectWebhooks(task.orgId, task.projectId, TRIGGER_TO_WEBHOOK[rule.triggerType] ?? "task.updated", {
        taskId: task.id, taskTitle: task.title, projectName: proj?.name ?? "", projectId: task.projectId,
        actorName: ctx.actorName ?? "Automation", status: task.status, message,
      });
    }
    return "channel";
  }

  await notifyProjectMembers({ orgId: task.orgId, projectId: task.projectId, taskId: task.id, actorId: ctx.actorId, type: "automation.notify" });
  return "inbox";
}

/** A task row as the engine wants it. */
export function snapshot(t: {
  id: string; orgId: string; projectId: string; title: string; status: string; assigneeId: string | null;
  labels: string[] | null; sectionId: string | null; createdBy: string | null;
}): TaskSnapshot {
  return {
    id: t.id, orgId: t.orgId, projectId: t.projectId, title: t.title, status: t.status,
    assigneeId: t.assigneeId, labels: [...(t.labels ?? [])], sectionId: t.sectionId, createdBy: t.createdBy,
  };
}
