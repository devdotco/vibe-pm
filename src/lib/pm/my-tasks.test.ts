import { describe, it, expect } from "vitest";
import {
  dueBucket, groupRows, matchesSearch, boardColumnFor, statusMoveRequests, gridTemplate, taskHref,
  type MyTaskLike,
} from "./my-tasks";

const now = new Date(2026, 11, 10, 15, 0, 0); // Thu 10 Dec 2026, local time

const row = (id: string, over: Partial<MyTaskLike["task"]> = {}, extra: Partial<MyTaskLike> = {}): MyTaskLike => ({
  task: { id, title: `Task ${id}`, status: "not_started", priority: "none", dueDate: null, projectId: "p1", ...over },
  projectName: "Alpha", sectionName: null, ...extra,
});

describe("dueBucket", () => {
  it("buckets by calendar day", () => {
    expect(dueBucket(null, now)).toBe("No date");
    expect(dueBucket("2026-12-09", now)).toBe("Overdue");
    expect(dueBucket("2026-12-10", now)).toBe("Today");
    expect(dueBucket("2026-12-11", now)).toBe("This week");
    expect(dueBucket("2026-12-16", now)).toBe("This week");
    expect(dueBucket("2026-12-17", now)).toBe("Later");
  });
});

describe("groupRows", () => {
  const rows = [
    row("a", { dueDate: "2026-12-20", priority: "low", projectId: "p2" }, { projectName: "Beta", sectionName: "Doing" }),
    row("b", { dueDate: "2026-12-01", priority: "urgent" }),
    row("c", { priority: "bogus" }, { sectionName: "Doing" }),
  ];

  it("None is one group, or nothing when empty", () => {
    expect(groupRows(rows, "none", now).map(g => g.rows.length)).toEqual([3]);
    expect(groupRows([], "none", now)).toEqual([]);
  });

  it("due date groups come in Overdue → No date order", () => {
    expect(groupRows(rows, "dueDate", now).map(g => g.label)).toEqual(["Overdue", "Later", "No date"]);
  });

  it("priority groups in urgency order; unknown counts as no priority", () => {
    expect(groupRows(rows, "priority", now).map(g => g.label)).toEqual(["Urgent", "Low", "No priority"]);
  });

  it("project groups by name, section keeps the Recently assigned bucket", () => {
    expect(groupRows(rows, "project", now).map(g => g.label)).toEqual(["Alpha", "Beta"]);
    expect(groupRows(rows, "section", now).map(g => [g.label, g.rows.map(r => r.task.id)])).toEqual([
      ["Doing", ["a", "c"]], ["Recently assigned", ["b"]],
    ]);
  });
});

describe("matchesSearch", () => {
  it("matches title, project or section, case-insensitively", () => {
    const r = row("x", { title: "Write Release Notes" }, { projectName: "Launch", sectionName: "Docs" });
    expect(matchesSearch(r, "")).toBe(true);
    expect(matchesSearch(r, "release")).toBe(true);
    expect(matchesSearch(r, "LAUNCH")).toBe(true);
    expect(matchesSearch(r, "docs")).toBe(true);
    expect(matchesSearch(r, "budget")).toBe(false);
  });
});

describe("board moves", () => {
  it("unknown statuses land in Not started", () => {
    expect(boardColumnFor("blocked")).toBe("blocked");
    expect(boardColumnFor("weird")).toBe("not_started");
  });

  it("completes through /complete and reopens through /reopen", () => {
    expect(statusMoveRequests("t", "in_progress", "completed")).toEqual([{ path: "/api/pm/tasks/t/complete", method: "POST" }]);
    expect(statusMoveRequests("t", "completed", "not_started")).toEqual([{ path: "/api/pm/tasks/t/reopen", method: "POST" }]);
    expect(statusMoveRequests("t", "completed", "blocked")).toEqual([
      { path: "/api/pm/tasks/t/reopen", method: "POST" },
      { path: "/api/pm/tasks/t", method: "PATCH", body: { status: "blocked" } },
    ]);
    expect(statusMoveRequests("t", "not_started", "in_progress")).toEqual([
      { path: "/api/pm/tasks/t", method: "PATCH", body: { status: "in_progress" } },
    ]);
    expect(statusMoveRequests("t", "blocked", "blocked")).toEqual([]);
  });
});

describe("list layout", () => {
  it("only visible columns take space", () => {
    expect(gridTemplate([])).toBe("8px 22px 16px 1fr 28px");
    expect(gridTemplate(["priority", "dueDate"])).toBe("8px 22px 16px 1fr 90px 100px 28px");
  });

  it("links a task the same way Home does", () => {
    expect(taskHref("p1", "t1")).toBe("/projects/p1?task=t1");
  });
});
