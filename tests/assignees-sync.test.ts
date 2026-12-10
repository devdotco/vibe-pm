import { describe, expect, it } from "vitest";
import { normalizeAssigneeIds, planSetPrimary, primaryAfterAdd, primaryAfterRemove } from "@/lib/pm/assignees";

/*
 * The rules that keep tasks.assignee_id and task_assignees in step. Every
 * write path (panel, create, bulk, import, automations, forms, service API,
 * chat webhook) goes through lib/pm/assignees, so these are the whole contract.
 */
const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

describe("primary assignee after adding someone", () => {
  it("the first assignee becomes the primary", () => {
    expect(primaryAfterAdd(null, A)).toBe(A);
  });
  it("a later assignee does not replace the primary", () => {
    expect(primaryAfterAdd(A, B)).toBe(A);
  });
});

describe("primary assignee after removing someone", () => {
  it("removing someone else keeps the primary", () => {
    expect(primaryAfterRemove(A, B, [A, B])).toBe(A);
  });
  it("removing the primary promotes the longest-standing remaining assignee", () => {
    expect(primaryAfterRemove(A, A, [A, B, C])).toBe(B);
  });
  it("removing the only assignee leaves the task unassigned", () => {
    expect(primaryAfterRemove(A, A, [A])).toBeNull();
  });
  it("a legacy primary with no task_assignees row survives removing another", () => {
    expect(primaryAfterRemove(A, B, [B])).toBe(A);
  });
  it("removing from a task with no primary picks the first remaining", () => {
    expect(primaryAfterRemove(null, B, [B, C])).toBe(C);
  });
});

describe("setting THE assignee (PATCH assigneeId / bulk assign)", () => {
  it("replacing someone removes their row and adds the new one", () => {
    expect(planSetPrimary(A, B)).toEqual({ add: B, remove: A });
  });
  it("clearing removes the previous primary's row", () => {
    expect(planSetPrimary(A, null)).toEqual({ add: null, remove: A });
  });
  it("assigning an unassigned task only adds", () => {
    expect(planSetPrimary(null, B)).toEqual({ add: B, remove: null });
  });
  it("re-setting the same person removes nobody", () => {
    expect(planSetPrimary(A, A)).toEqual({ add: A, remove: null });
  });
});

describe("assignees of a new task", () => {
  it("puts the primary first and drops blanks and duplicates", () => {
    expect(normalizeAssigneeIds(A, [B, null, A, undefined, C])).toEqual([A, B, C]);
  });
  it("is empty with nobody", () => {
    expect(normalizeAssigneeIds(undefined)).toEqual([]);
    expect(normalizeAssigneeIds(null, [])).toEqual([]);
  });
});
