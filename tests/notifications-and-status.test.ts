import { describe, expect, it } from "vitest";
import { assignedRecipients, completedRecipients, createdRecipients, milestoneRecipients } from "@/lib/pm/notifications";
import { isOverdue, reopenedStatus, sectionForStatus, statusPatch } from "@/lib/pm/task-status";

const ME = "me", A = "a", B = "b";

describe("who is notified", () => {
  it("assigned: the assignee, never someone assigning themselves", () => {
    expect(assignedRecipients(ME, [A])).toEqual([A]);
    expect(assignedRecipients(ME, [ME])).toEqual([]);
  });
  it("completed: creator and watchers, minus whoever completed it, once each", () => {
    expect(completedRecipients(ME, A, [A, B, ME])).toEqual([A, B]);
    expect(completedRecipients(A, A, [A])).toEqual([]);
  });
  it("created: only owners, not the creator, not assignees (they get 'assigned')", () => {
    expect(createdRecipients(ME, [ME, A, B], [B])).toEqual([A]);
    expect(createdRecipients(ME, [ME], [])).toEqual([]);
  });
  it("milestone reached: every member but the one who marked it", () => {
    expect(milestoneRecipients(ME, [ME, A, B, A])).toEqual([A, B]);
  });
});

describe("status and completion move together", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  it("completing stamps completed_at and completed_by", () => {
    expect(statusPatch("completed", "in_progress", ME, now)).toEqual({ status: "completed", completedAt: now, completedBy: ME });
  });
  it("leaving completed clears them", () => {
    expect(statusPatch("in_progress", "completed", ME, now)).toEqual({ status: "in_progress", completedAt: null, completedBy: null });
  });
  it("other changes leave them alone", () => {
    expect(statusPatch("blocked", "in_progress", ME, now)).toEqual({ status: "blocked" });
  });
  it("a reopened task returns to in progress only if work had started", () => {
    expect(reopenedStatus({ startDate: null, actualMinutes: null }, "2026-12-10")).toBe("not_started");
    expect(reopenedStatus({ startDate: "2026-12-01" }, "2026-12-10")).toBe("in_progress");
    expect(reopenedStatus({ startDate: "2027-01-01" }, "2026-12-10")).toBe("not_started");
    expect(reopenedStatus({ actualMinutes: 30 }, "2026-12-10")).toBe("in_progress");
  });
  it("finds the column for a status by name, case-insensitively", () => {
    const sections = [{ id: "1", name: "to do" }, { id: "2", name: "DONE" }];
    expect(sectionForStatus("completed", sections)?.id).toBe("2");
    expect(sectionForStatus("blocked", sections)).toBeUndefined();
  });
});

describe("overdue has one definition", () => {
  it("past due and not completed — blocked included, as Portfolio counts it", () => {
    expect(isOverdue({ dueDate: "2026-12-01", status: "blocked" }, "2026-12-10")).toBe(true);
    expect(isOverdue({ dueDate: "2026-12-01", status: "in_progress" }, "2026-12-10")).toBe(true);
    expect(isOverdue({ dueDate: "2026-12-01", status: "completed" }, "2026-12-10")).toBe(false);
    expect(isOverdue({ dueDate: "2026-12-10", status: "not_started" }, "2026-12-10")).toBe(false);
    expect(isOverdue({ dueDate: null, status: "not_started" }, "2026-12-10")).toBe(false);
  });
});
