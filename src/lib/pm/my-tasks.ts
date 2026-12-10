/**
 * Pure helpers behind the My Tasks screen: grouping, text search and the
 * board's status columns. Kept free of React so they can be tested.
 */

export interface MyTaskLike {
  task: {
    id: string; title: string; status: string; priority: string;
    dueDate: string | null; projectId: string;
  };
  projectName: string;
  sectionName: string | null;
}

export type GroupMode = "none" | "project" | "section" | "dueDate" | "priority";

export const GROUP_OPTIONS: { value: GroupMode; label: string }[] = [
  { value: "none", label: "None" },
  { value: "project", label: "Project" },
  { value: "section", label: "Section" },
  { value: "dueDate", label: "Due date" },
  { value: "priority", label: "Priority" },
];

export const DUE_BUCKETS = ["Overdue", "Today", "This week", "Later", "No date"] as const;
export type DueBucket = (typeof DUE_BUCKETS)[number];

export const PRIORITY_GROUPS = ["urgent", "high", "medium", "low", "none"] as const;
const PRIORITY_LABEL: Record<string, string> = {
  urgent: "Urgent", high: "High", medium: "Medium", low: "Low", none: "No priority",
};

/** Local calendar date as YYYY-MM-DD (due dates are stored as plain dates). */
export function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Which due-date group a task falls in. "This week" is the next six days
 * after today; anything further out is "Later". Compared as YYYY-MM-DD
 * strings, so time zones can't move a task across a day boundary.
 */
export function dueBucket(dueDate: string | null, now: Date = new Date()): DueBucket {
  if (!dueDate) return "No date";
  const day = dueDate.slice(0, 10);
  const today = localDateKey(now);
  if (day < today) return "Overdue";
  if (day === today) return "Today";
  const weekEnd = new Date(now);
  weekEnd.setDate(weekEnd.getDate() + 6);
  if (day <= localDateKey(weekEnd)) return "This week";
  return "Later";
}

export const RECENTLY_ASSIGNED = "Recently assigned";

/**
 * Split rows into named groups, in display order. Row order inside a group is
 * kept, so sorting first and grouping second gives sorted groups.
 */
export function groupRows<T extends MyTaskLike>(rows: T[], mode: GroupMode, now: Date = new Date()): { key: string; label: string; rows: T[] }[] {
  if (mode === "none") return rows.length ? [{ key: "all", label: "All tasks", rows }] : [];

  const map = new Map<string, { key: string; label: string; rows: T[] }>();
  const put = (key: string, label: string, row: T) => {
    const g = map.get(key);
    if (g) g.rows.push(row); else map.set(key, { key, label, rows: [row] });
  };

  for (const r of rows) {
    if (mode === "project") put(r.task.projectId, r.projectName, r);
    else if (mode === "section") put(r.sectionName ?? RECENTLY_ASSIGNED, r.sectionName ?? RECENTLY_ASSIGNED, r);
    else if (mode === "dueDate") { const b = dueBucket(r.task.dueDate, now); put(b, b, r); }
    else {
      const p = (PRIORITY_GROUPS as readonly string[]).includes(r.task.priority) ? r.task.priority : "none";
      put(p, PRIORITY_LABEL[p]!, r);
    }
  }

  const groups = [...map.values()];
  if (mode === "dueDate") return groups.sort((a, b) => DUE_BUCKETS.indexOf(a.key as DueBucket) - DUE_BUCKETS.indexOf(b.key as DueBucket));
  if (mode === "priority") return groups.sort((a, b) => PRIORITY_GROUPS.indexOf(a.key as never) - PRIORITY_GROUPS.indexOf(b.key as never));
  if (mode === "project") return groups.sort((a, b) => a.label.localeCompare(b.label));
  return groups; // section: first-seen order, as before
}

/** Case-insensitive match on the task title, its project or its section. */
export function matchesSearch(row: MyTaskLike, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return row.task.title.toLowerCase().includes(q)
    || row.projectName.toLowerCase().includes(q)
    || (row.sectionName ?? "").toLowerCase().includes(q);
}

export const BOARD_COLUMNS = [
  { status: "not_started", label: "Not started", color: "#6c7484" },
  { status: "in_progress", label: "In progress", color: "#2563eb" },
  { status: "blocked", label: "Blocked", color: "#bf2434" },
  { status: "completed", label: "Completed", color: "#0f7a52" },
] as const;
export type BoardStatus = (typeof BOARD_COLUMNS)[number]["status"];

/** Unknown statuses land in "Not started" rather than disappearing. */
export function boardColumnFor(status: string): BoardStatus {
  return BOARD_COLUMNS.some(c => c.status === status) ? status as BoardStatus : "not_started";
}

/**
 * The API calls that move a task between board columns. Completing goes
 * through /complete and leaving Completed through /reopen, so completedAt and
 * the completion events stay right; any other move is a PATCH of status.
 */
export function statusMoveRequests(taskId: string, from: string, to: BoardStatus): { path: string; method: "POST" | "PATCH"; body?: { status: string } }[] {
  if (from === to) return [];
  if (to === "completed") return [{ path: `/api/pm/tasks/${taskId}/complete`, method: "POST" }];
  const steps: { path: string; method: "POST" | "PATCH"; body?: { status: string } }[] = [];
  if (from === "completed") steps.push({ path: `/api/pm/tasks/${taskId}/reopen`, method: "POST" });
  // reopen leaves the task not_started; only PATCH if that isn't the target.
  if (!(from === "completed" && to === "not_started")) {
    steps.push({ path: `/api/pm/tasks/${taskId}`, method: "PATCH", body: { status: to } });
  }
  return steps;
}

export type MyTaskColumn = "dueDate" | "collaborators" | "project" | "priority";
export const MY_TASK_COLUMNS: { key: MyTaskColumn; label: string; width: string }[] = [
  { key: "dueDate", label: "Due date", width: "90px" },
  { key: "collaborators", label: "Collaborators", width: "100px" },
  { key: "project", label: "Project", width: "140px" },
  { key: "priority", label: "Priority", width: "100px" },
];

/** Grid template: dot, checkbox, expander, name, the visible columns, menu. */
export function gridTemplate(visible: MyTaskColumn[]): string {
  const cols = MY_TASK_COLUMNS.filter(c => visible.includes(c.key)).map(c => c.width);
  return ["8px", "22px", "16px", "1fr", ...cols, "28px"].join(" ");
}

/** The task's address inside the app (basePath is added by Link / withBase). */
export function taskHref(projectId: string, taskId: string): string {
  return `/projects/${projectId}?task=${taskId}`;
}
