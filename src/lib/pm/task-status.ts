/*
 * Task status, and what changing it implies for the completion columns.
 *
 * Status and `completed_at` drifted apart: PATCH { status: 'completed' } left
 * `completed_at` empty (so "completed in the last 30 days" never saw it), and
 * moving a task out of completed by PATCH kept the old timestamp. Every path
 * that sets a status goes through `statusPatch` now.
 */

export const TASK_STATUSES = ["not_started", "in_progress", "blocked", "completed"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export function isTaskStatus(v: unknown): v is TaskStatus {
  return typeof v === "string" && (TASK_STATUSES as readonly string[]).includes(v);
}

export function statusPatch(
  next: string,
  previous: string,
  actorId: string | null,
  now: Date = new Date(),
): { status: string; completedAt?: Date | null; completedBy?: string | null } {
  if (next === previous) return { status: next };
  if (next === "completed") return { status: next, completedAt: now, completedBy: actorId };
  if (previous === "completed") return { status: next, completedAt: null, completedBy: null };
  return { status: next };
}

/**
 * Where a reopened task goes back to: in progress if work had visibly started
 * (a start date in the past, or time logged), otherwise not started.
 */
export function reopenedStatus(task: { startDate?: string | null; actualMinutes?: number | null }, today: string): TaskStatus {
  if ((task.actualMinutes ?? 0) > 0) return "in_progress";
  if (task.startDate && task.startDate <= today) return "in_progress";
  return "not_started";
}

/**
 * Overdue, one definition for every count: past its due date and not
 * completed. Blocked tasks count — a blocked task past its date is still late,
 * which is what Portfolio has always shown.
 */
/** The board column each status belongs in, by the default section names. */
export const STATUS_TO_SECTION: Record<string, string> = {
  not_started: "To Do",
  in_progress: "In Progress",
  blocked: "Blocked",
  completed: "Done",
};

/** The section (of these) that a task with this status belongs in, if the project has one. */
export function sectionForStatus<S extends { id: string; name: string }>(status: string, sections: S[]): S | undefined {
  const name = STATUS_TO_SECTION[status];
  if (!name) return undefined;
  return sections.find((s) => s.name.toLowerCase() === name.toLowerCase());
}

export function isOverdue(task: { dueDate: string | null; status: string }, today: string): boolean {
  return !!task.dueDate && task.dueDate < today && task.status !== "completed";
}
