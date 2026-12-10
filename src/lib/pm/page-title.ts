/** The TopBar heading for a path inside the /pm basePath (usePathname() has no /pm prefix). */
export function getPageTitle(pathname: string): string {
  if (pathname === "/home" || pathname === "/") return "Home";
  if (pathname === "/my-tasks") return "My Tasks";
  if (pathname === "/inbox") return "Inbox";
  if (pathname === "/goals") return "Goals";
  if (pathname === "/portfolios") return "Portfolios";
  if (pathname === "/projects") return "Projects";
  if (pathname === "/workspaces") return "Workspaces";
  if (pathname.startsWith("/workspaces/")) return "Workspace";
  if (pathname.startsWith("/search")) return "Search";
  if (pathname === "/admin/users" || pathname.startsWith("/admin/users/")) return "Members";
  if (pathname.startsWith("/admin")) return "Admin";
  if (pathname === "/forms") return "Forms";
  if (pathname.startsWith("/forms/submissions/")) return "Form Submission";
  if (pathname.startsWith("/forms/")) return pathname.endsWith("/edit") ? "Edit Form" : "Form";
  if (pathname === "/tasks/new") return "New Task";
  if (pathname.startsWith("/tasks/")) return "Task";
  if (pathname.startsWith("/projects/")) {
    const parts = pathname.split("/");
    if (parts.length === 3) return "Project";
    if (parts[3] === "stats") return "Project Stats";
    if (parts[3] === "settings") return "Project Settings";
    if (parts[3] === "tasks") return "Task";
  }
  return "Projects";
}
