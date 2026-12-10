import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The automation engine (lib/pm/automations): which triggers fire for which
 * events, what each action plans to do, the POST body's validation, and —
 * against a stubbed database — that running a rule writes what it should,
 * posts to a linked channel, and falls back to the Inbox when none is linked.
 */

// ── A stand-in database: every chain resolves to the next queued select result.
const state = vi.hoisted(() => ({
  selects: [] as unknown[][],
  updates: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/db", () => {
  const chain = (result: unknown): unknown => {
    const target = function () {};
    return new Proxy(target, {
      get(_t, prop) {
        if (prop === "then") return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result).then(res, rej);
        return () => chain(result);
      },
    });
  };
  return {
    db: {
      select: () => chain(state.selects.shift() ?? []),
      update: () => ({ set: (v: Record<string, unknown>) => { state.updates.push(v); return chain(undefined); } }),
      insert: () => chain([]),
      delete: () => chain(undefined),
    },
  };
});
const mocks = vi.hoisted(() => ({
  logActivity: vi.fn(async () => {}),
  dispatchEvent: vi.fn(async () => true),
  fireProjectWebhooks: vi.fn(async () => 1),
  addAssignee: vi.fn(async () => true),
  notifyAssigned: vi.fn(async () => {}),
  notifyCompleted: vi.fn(async () => {}),
  notifyProjectMembers: vi.fn(async () => 2),
}));
vi.mock("@/lib/activity", () => ({ logActivity: mocks.logActivity }));
vi.mock("@/lib/webhooks/dispatcher", () => ({ dispatchEvent: mocks.dispatchEvent }));
vi.mock("@/lib/webhooks", () => ({ fireProjectWebhooks: mocks.fireProjectWebhooks }));
vi.mock("@/lib/pm/assignees", () => ({ addAssignee: mocks.addAssignee }));
vi.mock("@/lib/pm/notifications", () => ({
  notifyAssigned: mocks.notifyAssigned,
  notifyCompleted: mocks.notifyCompleted,
  notifyProjectMembers: mocks.notifyProjectMembers,
}));

import {
  automationMatches,
  CreateAutomationSchema,
  planAutomationAction,
  runAutomations,
  type TaskSnapshot,
} from "@/lib/pm/automations";
import type { Automation } from "@/lib/db/schema";

const ORG = "org-1";
const PROJECT = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-0000000000aa";
const SECTION = "00000000-0000-4000-8000-0000000000bb";

const task = (over: Partial<TaskSnapshot> = {}): TaskSnapshot => ({
  id: "00000000-0000-4000-8000-0000000000cc", orgId: ORG, projectId: PROJECT, title: "Ship it",
  status: "not_started", assigneeId: null, labels: [], sectionId: null, createdBy: USER, ...over,
});
const rule = (over: Partial<Automation>): Automation => ({
  id: "00000000-0000-4000-8000-0000000000dd", projectId: PROJECT, orgId: ORG, name: "Rule",
  triggerType: "task.created", triggerConditions: {}, actionType: "add_label", actionParams: { label: "x" },
  isEnabled: true, runCount: 0, lastRunAt: null, createdBy: USER, createdAt: new Date(), ...over,
});

beforeEach(() => {
  state.selects = [];
  state.updates = [];
  Object.values(mocks).forEach((m) => m.mockClear());
});

describe("which triggers fire", () => {
  it("task.created fires for a create, not an update", () => {
    expect(automationMatches(rule({ triggerType: "task.created" }), { kind: "created", task: task() })).toBe(true);
    expect(automationMatches(rule({ triggerType: "task.created" }), { kind: "updated", before: task(), after: task() })).toBe(false);
  });
  it("task.completed fires on the transition into completed only", () => {
    const r = rule({ triggerType: "task.completed" });
    expect(automationMatches(r, { kind: "updated", before: task(), after: task({ status: "completed" }) })).toBe(true);
    expect(automationMatches(r, { kind: "updated", before: task({ status: "completed" }), after: task({ status: "completed" }) })).toBe(false);
    expect(automationMatches(r, { kind: "created", task: task({ status: "completed" }) })).toBe(true);
  });
  it("task.overdue fires only from the overdue sweep", () => {
    const r = rule({ triggerType: "task.overdue" });
    expect(automationMatches(r, { kind: "overdue", task: task() })).toBe(true);
    expect(automationMatches(r, { kind: "created", task: task() })).toBe(false);
  });
  it("status.changed honours an optional target status", () => {
    const any = rule({ triggerType: "status.changed", triggerConditions: {} });
    const toBlocked = rule({ triggerType: "status.changed", triggerConditions: { value: "blocked" } });
    const ev = { kind: "updated" as const, before: task(), after: task({ status: "in_progress" }) };
    expect(automationMatches(any, ev)).toBe(true);
    expect(automationMatches(toBlocked, ev)).toBe(false);
    expect(automationMatches(toBlocked, { ...ev, after: task({ status: "blocked" }) })).toBe(true);
    expect(automationMatches(any, { kind: "updated", before: task(), after: task() })).toBe(false);
  });
  it("task.assigned fires for a new assignee on either side of the record", () => {
    const r = rule({ triggerType: "task.assigned" });
    expect(automationMatches(r, { kind: "updated", before: task(), after: task({ assigneeId: USER }) })).toBe(true);
    expect(automationMatches(r, { kind: "updated", before: task(), after: task(), assigneesAdded: [USER] })).toBe(true);
    expect(automationMatches(r, { kind: "created", task: task(), assigneeIds: [USER] })).toBe(true);
    expect(automationMatches(r, { kind: "created", task: task() })).toBe(false);
  });
  it("an unknown trigger never fires", () => {
    expect(automationMatches(rule({ triggerType: "task.exploded" }), { kind: "created", task: task() })).toBe(false);
  });
});

describe("what an action plans", () => {
  it("change_status only to a valid, different status", () => {
    expect(planAutomationAction(rule({ actionType: "change_status", actionParams: { status: "blocked" } }), task())).toEqual({ type: "change_status", status: "blocked" });
    expect(planAutomationAction(rule({ actionType: "change_status", actionParams: { status: "in_review" } }), task())).toBeNull();
    expect(planAutomationAction(rule({ actionType: "change_status", actionParams: { status: "not_started" } }), task())).toBeNull();
  });
  it("add_label skips a label the task already has", () => {
    expect(planAutomationAction(rule({ actionType: "add_label", actionParams: { label: "x" } }), task({ labels: ["x"] }))).toBeNull();
  });
  it("move_section skips the section it is already in", () => {
    expect(planAutomationAction(rule({ actionType: "move_section", actionParams: { sectionId: SECTION } }), task({ sectionId: SECTION }))).toBeNull();
    expect(planAutomationAction(rule({ actionType: "move_section", actionParams: { sectionId: SECTION } }), task())).toEqual({ type: "move_section", sectionId: SECTION });
  });
  it("notify_channel uses the rule's message, or its name", () => {
    expect(planAutomationAction(rule({ actionType: "notify_channel", actionParams: {}, name: "Heads up" }), task())).toEqual({ type: "notify_channel", message: "Heads up" });
  });
});

describe("the POST body", () => {
  const base = { name: "R", triggerType: "task.created", actionType: "change_status", actionParams: { status: "in_progress" } };
  it("accepts a valid rule", () => {
    expect(CreateAutomationSchema.safeParse(base).success).toBe(true);
  });
  it("rejects statuses that do not exist", () => {
    expect(CreateAutomationSchema.safeParse({ ...base, actionParams: { status: "cancelled" } }).success).toBe(false);
    expect(CreateAutomationSchema.safeParse({ ...base, actionParams: { status: "in_review" } }).success).toBe(false);
  });
  it("rejects unknown triggers and actions", () => {
    expect(CreateAutomationSchema.safeParse({ ...base, triggerType: "whenever" }).success).toBe(false);
    expect(CreateAutomationSchema.safeParse({ ...base, actionType: "launch" }).success).toBe(false);
  });
  it("assign_user needs a person id, move_section a section id", () => {
    expect(CreateAutomationSchema.safeParse({ ...base, actionType: "assign_user", actionParams: { userId: "bob" } }).success).toBe(false);
    expect(CreateAutomationSchema.safeParse({ ...base, actionType: "assign_user", actionParams: { userId: USER } }).success).toBe(true);
    expect(CreateAutomationSchema.safeParse({ ...base, actionType: "move_section", actionParams: {} }).success).toBe(false);
    expect(CreateAutomationSchema.safeParse({ ...base, actionType: "move_section", actionParams: { sectionId: SECTION } }).success).toBe(true);
  });
  it("needs a name", () => {
    expect(CreateAutomationSchema.safeParse({ ...base, name: "  " }).success).toBe(false);
  });
});

describe("running rules", () => {
  it("change_status to completed writes completed_at and notifies, and bumps the run count", async () => {
    const r = rule({ triggerType: "task.created", actionType: "change_status", actionParams: { status: "completed" } });
    const res = await runAutomations({ kind: "created", task: task() }, { actorId: USER }, [r]);
    expect(res.ran).toBe(1);
    expect(state.updates[0]).toMatchObject({ status: "completed", completedBy: USER });
    expect(state.updates[0]!.completedAt).toBeInstanceOf(Date);
    expect(mocks.notifyCompleted).toHaveBeenCalledOnce();
    expect(state.updates[1]).toMatchObject({ runCount: 1 });
  });

  it("skips rules from another org or project, and disabled ones", async () => {
    const res = await runAutomations({ kind: "created", task: task() }, { actorId: USER }, [
      rule({ orgId: "other-org" }), rule({ projectId: "00000000-0000-4000-8000-000000000999" }), rule({ isEnabled: false }),
    ]);
    expect(res.ran).toBe(0);
    expect(state.updates).toHaveLength(0);
  });

  it("assign_user goes through the assignee sync and notifies the new assignee", async () => {
    state.selects.push([{ id: USER }]); // the user lookup
    const r = rule({ triggerType: "task.created", actionType: "assign_user", actionParams: { userId: USER } });
    await runAutomations({ kind: "created", task: task() }, { actorId: null }, [r]);
    expect(mocks.addAssignee).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: USER, orgId: ORG }));
    expect(mocks.notifyAssigned).toHaveBeenCalledWith(expect.objectContaining({ assigneeId: USER }), null, [USER]);
  });

  it("assign_user does nothing for someone outside the org", async () => {
    state.selects.push([]); // no such user in this org
    const r = rule({ actionType: "assign_user", actionParams: { userId: USER } });
    await runAutomations({ kind: "created", task: task() }, { actorId: null }, [r]);
    expect(mocks.addAssignee).not.toHaveBeenCalled();
  });

  it("notify_channel posts to the linked channel, past the notifyOn filter", async () => {
    state.selects.push([{ channel: "chan-1" }], []); // settings, channel links
    const r = rule({ triggerType: "task.completed", actionType: "notify_channel", actionParams: { message: "Done!" } });
    const res = await runAutomations(
      { kind: "updated", before: task(), after: task({ status: "completed" }) }, { actorId: USER }, [r],
    );
    expect(res.notified).toEqual(["channel"]);
    expect(mocks.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "task.completed", orgId: ORG, projectId: PROJECT, data: expect.objectContaining({ message: "Done!" }) }),
      { force: true },
    );
    expect(mocks.notifyProjectMembers).not.toHaveBeenCalled();
  });

  it("notify_channel with only a channel link fires the project webhooks", async () => {
    state.selects.push([], [{ id: "link-1" }], [{ name: "Apollo" }]);
    const r = rule({ triggerType: "task.created", actionType: "notify_channel", actionParams: {} });
    const res = await runAutomations({ kind: "created", task: task() }, { actorId: USER }, [r]);
    expect(res.notified).toEqual(["channel"]);
    expect(mocks.fireProjectWebhooks).toHaveBeenCalledWith(ORG, PROJECT, "task.created", expect.objectContaining({ projectName: "Apollo" }));
  });

  it("notify_channel with no channel linked notifies project members in the Inbox", async () => {
    state.selects.push([], []); // no settings channel, no links
    const r = rule({ triggerType: "task.overdue", actionType: "notify_channel", actionParams: {} });
    const res = await runAutomations({ kind: "overdue", task: task() }, { actorId: null }, [r]);
    expect(res.notified).toEqual(["inbox"]);
    expect(mocks.notifyProjectMembers).toHaveBeenCalledWith(expect.objectContaining({ orgId: ORG, projectId: PROJECT, type: "automation.notify" }));
    expect(mocks.dispatchEvent).not.toHaveBeenCalled();
  });

  it("one rule failing does not stop the next", async () => {
    mocks.logActivity.mockRejectedValueOnce(new Error("boom"));
    const res = await runAutomations({ kind: "created", task: task() }, { actorId: USER }, [
      rule({ actionType: "add_label", actionParams: { label: "a" } }),
      rule({ id: "00000000-0000-4000-8000-0000000000ee", actionType: "add_label", actionParams: { label: "b" } }),
    ]);
    expect(res.ran).toBe(1);
  });
});
