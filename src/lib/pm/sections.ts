/**
 * Where tasks go when their section cannot be shown.
 *
 * `tasks.section_id` is nullable and every task born from an import, the
 * service API or the chat webhook arrives without one. A section can also be
 * archived out from under its tasks, and the sections endpoint only returns
 * `isArchived: false` — so from a view's point of view that task's section
 * simply is not there. Both views used to group by matching a task's section
 * against the sections they had, which meant these tasks matched nothing and
 * rendered nowhere at all: loaded, counted, then silently dropped.
 *
 * Shared so the list and the board agree on the rule and on the label.
 */
export const NO_SECTION_KEY = "__no_section__";
export const NO_SECTION_LABEL = "(No section)";

/** True when this task has no section, or one that is not on screen. */
export function hasNoVisibleSection(
  sectionId: string | null | undefined,
  visibleSectionIds: Set<string>,
): boolean {
  return !sectionId || !visibleSectionIds.has(sectionId);
}

/**
 * Which section a new task goes in.
 *
 *   - a section id → that section (the caller checks it is in the project);
 *   - `null` → no section: the "(No section)" group/column asked for exactly that;
 *   - omitted → the parent's section for a subtask; otherwise the section
 *     matching the status the caller set ("In Progress" for in_progress); otherwise
 *     the project's first section; otherwise none.
 *
 * Omitted used to mean "no section" too, so a task added from a list grouped by
 * priority or assignee vanished into "(No section)" instead of the project's
 * first column.
 */
export function resolveCreateSectionId(input: {
  requested: string | null | undefined;
  parentSectionId?: string | null;
  isSubtask?: boolean;
  status?: string | null;
  sections: Array<{ id: string; name: string; position: number }>;
  statusToSection?: Record<string, string>;
}): string | null {
  if (typeof input.requested === "string") return input.requested;
  if (input.requested === null) return null;
  if (input.isSubtask) return input.parentSectionId ?? null;
  const ordered = [...input.sections].sort((a, b) => a.position - b.position);
  if (input.status && input.statusToSection?.[input.status]) {
    const want = input.statusToSection[input.status]!.toLowerCase();
    const match = ordered.find((s) => s.name.toLowerCase() === want);
    if (match) return match.id;
  }
  return ordered[0]?.id ?? null;
}
