import { describe, it, expect } from "vitest";
import { getPageTitle } from "./page-title";

describe("getPageTitle", () => {
  it("names every top-level screen", () => {
    expect(getPageTitle("/home")).toBe("Home");
    expect(getPageTitle("/forms")).toBe("Forms");
    expect(getPageTitle("/forms/abc/edit")).toBe("Edit Form");
    expect(getPageTitle("/goals")).toBe("Goals");
    expect(getPageTitle("/search")).toBe("Search");
    expect(getPageTitle("/workspaces")).toBe("Workspaces");
    expect(getPageTitle("/workspaces/t1")).toBe("Workspace");
    expect(getPageTitle("/admin/users")).toBe("Members");
  });

  it("drops the stale milestones mapping and falls back to Projects", () => {
    expect(getPageTitle("/projects/p1/milestones")).toBe("Projects");
    expect(getPageTitle("/somewhere-else")).toBe("Projects");
  });
});
