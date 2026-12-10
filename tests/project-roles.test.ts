import { describe, expect, it } from "vitest";
import { projectPermissions } from "@/lib/pm/access";
import { isOrgAdmin } from "@/lib/auth/roles";

describe("project roles", () => {
  it("viewers cannot change tasks or settings", () => {
    expect(projectPermissions({ memberRole: "viewer", orgAdmin: false })).toMatchObject({ canEditTasks: false, canManage: false });
  });
  it("editors change tasks but not settings or members", () => {
    expect(projectPermissions({ memberRole: "editor", orgAdmin: false })).toMatchObject({ canEditTasks: true, canManage: false });
  });
  it("owners and admins change everything", () => {
    expect(projectPermissions({ memberRole: "owner", orgAdmin: false })).toMatchObject({ canEditTasks: true, canManage: true });
    expect(projectPermissions({ memberRole: "admin", orgAdmin: false })).toMatchObject({ canEditTasks: true, canManage: true });
  });
  it("the project's creator is its owner even without a member row", () => {
    expect(projectPermissions({ memberRole: null, orgAdmin: false, isCreator: true })).toMatchObject({ canEditTasks: true, canManage: true });
  });
  it("an org admin with no member row keeps full access — nobody is locked out", () => {
    expect(projectPermissions({ memberRole: null, orgAdmin: true })).toMatchObject({ canEditTasks: true, canManage: true });
  });
  it("an org admin who is only a viewer on the project still has full access", () => {
    expect(projectPermissions({ memberRole: "viewer", orgAdmin: true })).toMatchObject({ canEditTasks: true, canManage: true });
  });
  it("someone in the org with no member row keeps task access but cannot manage", () => {
    expect(projectPermissions({ memberRole: undefined, orgAdmin: false })).toMatchObject({ canEditTasks: true, canManage: false });
  });
  it("an unknown stored role is treated as no role, never as more", () => {
    expect(projectPermissions({ memberRole: "superuser", orgAdmin: false })).toMatchObject({ role: null, canManage: false });
  });
});

describe("which shell roles are org admins", () => {
  it.each(["WORKSPACE_ADMIN", "SUPER_ADMIN", "ENTITY_ADMIN", "PLATFORM_ADMIN"])("%s bypasses project roles", (shellRole) => {
    expect(isOrgAdmin({ shellRole })).toBe(true);
    expect(projectPermissions({ memberRole: "viewer", orgAdmin: isOrgAdmin({ shellRole }) }).canManage).toBe(true);
  });
  it.each(["VIEWER", "OPERATOR", null])("%s does not", (shellRole) => {
    expect(isOrgAdmin({ shellRole })).toBe(false);
  });
});
