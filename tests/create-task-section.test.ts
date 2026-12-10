import { describe, expect, it } from "vitest";
import { CreateTaskSchema } from "@/lib/validate";
import { resolveCreateSectionId } from "@/lib/pm/sections";
import { STATUS_TO_SECTION } from "@/lib/pm/task-status";

const PROJECT = "00000000-0000-4000-8000-000000000001";
const S_BACKLOG = "00000000-0000-4000-8000-0000000000b1";
const S_TODO = "00000000-0000-4000-8000-0000000000b2";
const S_DOING = "00000000-0000-4000-8000-0000000000b3";
const sections = [
  { id: S_DOING, name: "In Progress", position: 3000 },
  { id: S_BACKLOG, name: "Backlog", position: 1000 },
  { id: S_TODO, name: "To Do", position: 2000 },
];

describe("POST /api/pm/tasks body: sectionId", () => {
  it("accepts null — the (No section) group and column send exactly that", () => {
    const r = CreateTaskSchema.safeParse({ title: "A", projectId: PROJECT, sectionId: null });
    expect(r.success).toBe(true);
    expect(r.success && r.data.sectionId).toBeNull();
  });
  it("accepts a section id and an omitted one", () => {
    expect(CreateTaskSchema.safeParse({ title: "A", projectId: PROJECT, sectionId: S_TODO }).success).toBe(true);
    expect(CreateTaskSchema.safeParse({ title: "A", projectId: PROJECT }).success).toBe(true);
  });
  it("still rejects a section that is not a uuid", () => {
    expect(CreateTaskSchema.safeParse({ title: "A", projectId: PROJECT, sectionId: "todo" }).success).toBe(false);
  });
  it("accepts null assignee and due date from clients that send them", () => {
    expect(CreateTaskSchema.safeParse({ title: "A", projectId: PROJECT, assigneeId: null, dueDate: null }).success).toBe(true);
  });
});

describe("where a new task goes", () => {
  it("an explicit section wins", () => {
    expect(resolveCreateSectionId({ requested: S_DOING, sections })).toBe(S_DOING);
  });
  it("explicit null means no section", () => {
    expect(resolveCreateSectionId({ requested: null, sections })).toBeNull();
  });
  it("omitted with a status goes to that status's column", () => {
    expect(resolveCreateSectionId({ requested: undefined, status: "in_progress", statusToSection: STATUS_TO_SECTION, sections })).toBe(S_DOING);
  });
  it("omitted without a status goes to the first section by position", () => {
    expect(resolveCreateSectionId({ requested: undefined, sections })).toBe(S_BACKLOG);
  });
  it("omitted with a status no section matches still goes to the first section", () => {
    expect(resolveCreateSectionId({ requested: undefined, status: "blocked", statusToSection: STATUS_TO_SECTION, sections })).toBe(S_BACKLOG);
  });
  it("a subtask follows its parent's section", () => {
    expect(resolveCreateSectionId({ requested: undefined, isSubtask: true, parentSectionId: S_TODO, sections })).toBe(S_TODO);
    expect(resolveCreateSectionId({ requested: undefined, isSubtask: true, parentSectionId: null, sections })).toBeNull();
  });
  it("a project with no sections gets no section", () => {
    expect(resolveCreateSectionId({ requested: undefined, sections: [] })).toBeNull();
  });
});
