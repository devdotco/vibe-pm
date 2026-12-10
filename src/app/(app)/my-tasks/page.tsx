"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format, parseISO, isBefore, startOfDay, endOfDay, addDays } from "date-fns";
import { apiFetch, withBase } from "@/lib/base-path";
import { RECENT_COMPLETED_DAYS, type CompletedScope } from "@/lib/pm/completed-scope";
import {
  GROUP_OPTIONS, MY_TASK_COLUMNS, groupRows, gridTemplate, matchesSearch, statusMoveRequests, taskHref,
  type BoardStatus, type GroupMode, type MyTaskColumn,
} from "@/lib/pm/my-tasks";
import { PriorityBadge } from "@/components/pm/PriorityBadge";
import { NewTaskModal } from "@/components/pm/TopBar";
import { MyTasksBoard } from "@/components/pm/my-tasks/MyTasksBoard";
import { MyTasksCalendar } from "@/components/pm/my-tasks/MyTasksCalendar";
import { MyTasksFiles } from "@/components/pm/my-tasks/MyTasksFiles";

// ── Types ─────────────────────────────────────────────────────────────────────

interface Assignee { id: string; name: string; }

interface TaskRow {
  task: {
    id: string; title: string; status: string; priority: string;
    dueDate: string | null; projectId: string; completedAt: string | null;
    sectionId: string | null; parentTaskId: string | null; createdAt: string; updatedAt?: string;
  };
  projectName: string; projectColor: string; sectionName: string | null;
  commentCount: number; subtaskCount: number; attachmentCount?: number;
  assignees: Assignee[];
}

type ViewTab = "list" | "board" | "calendar" | "files";
type SortField = "default" | "dueDate" | "priority" | "title" | "updatedAt";
interface Filters { priorities: string[]; dueDates: string[]; }

// ── Constants ─────────────────────────────────────────────────────────────────

const PRIORITY_ORDER: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
const PRIORITY_COLORS: Record<string, string> = {
  urgent: "#ef4444", high: "#f97316", medium: "#eab308", low: "#22c55e", none: "#9ca3af",
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function hashColor(str: string): string {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  const colors = ["#2563eb", "#0d8f80", "#0f7a52", "#a6620a", "#bf2434", "#6d4be0", "#0891b2", "#059669"];
  return colors[Math.abs(h) % colors.length]!;
}

function avatarInitial(name: string): string {
  return name.charAt(0).toUpperCase();
}

// ── Checkbox ──────────────────────────────────────────────────────────────────

function Checkbox({ done, onToggle }: { done: boolean; onToggle: () => void }) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      onClick={onToggle}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={done ? "Mark incomplete" : "Mark complete"}
      style={{
        width: "16px", height: "16px", borderRadius: "50%",
        border: done ? "none" : `2px solid ${hovered ? "#22c55e" : "var(--border-strong, #cbd5e1)"}`,
        background: done ? "#22c55e" : hovered ? "#22c55e18" : "transparent",
        cursor: "pointer", padding: 0, flexShrink: 0,
        display: "flex", alignItems: "center", justifyContent: "center",
        transition: "background 0.12s, border-color 0.12s",
      }}
    >
      {(done || hovered) && (
        <svg width="9" height="7" viewBox="0 0 9 7" fill="none">
          <path d="M1 3.5L3.5 6L8 1" stroke={done ? "white" : "#22c55e"} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  );
}

// ── AvatarStack ───────────────────────────────────────────────────────────────

function AvatarStack({ assignees }: { assignees: Assignee[] }) {
  if (!assignees || assignees.length === 0)
    return <span style={{ color: "var(--text-muted)", fontSize: "12px" }}>—</span>;
  const shown = assignees.slice(0, 3);
  const extra = assignees.length - shown.length;
  return (
    <div style={{ display: "flex", alignItems: "center" }}>
      {shown.map((a, i) => (
        <div key={a.id} title={a.name} style={{
          width: "20px", height: "20px", borderRadius: "50%",
          background: hashColor(a.id),
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: "8px", fontWeight: 700, color: "#fff",
          border: "2px solid var(--bg, #fff)",
          marginLeft: i > 0 ? "-5px" : "0",
          position: "relative", zIndex: shown.length - i,
          flexShrink: 0,
        }}>{avatarInitial(a.name)}</div>
      ))}
      {extra > 0 && (
        <div style={{
          width: "20px", height: "20px", borderRadius: "50%",
          background: "var(--panel-hover)", border: "2px solid var(--bg, #fff)",
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: "8px", fontWeight: 600, color: "var(--text-muted)",
          marginLeft: "-5px", flexShrink: 0,
        }}>+{extra}</div>
      )}
    </div>
  );
}

// ── Filter helpers ────────────────────────────────────────────────────────────

function matchesDueFilter(dueDate: string | null, filterDue: string): boolean {
  const today = startOfDay(new Date());
  const todayEnd = endOfDay(new Date());
  const weekEnd = endOfDay(addDays(new Date(), 7));
  if (filterDue === "no_date") return !dueDate;
  if (!dueDate) return false;
  const d = parseISO(dueDate);
  if (filterDue === "today") return d >= today && d <= todayEnd;
  if (filterDue === "overdue") return isBefore(d, today);
  if (filterDue === "this_week") return d >= today && d <= weekEnd;
  return false;
}

function applyFilters(rows: TaskRow[], filters: Filters): TaskRow[] {
  return rows.filter(r => {
    if (filters.priorities.length > 0 && !filters.priorities.includes(r.task.priority)) return false;
    if (filters.dueDates.length > 0) {
      const ok = filters.dueDates.some(d => matchesDueFilter(r.task.dueDate, d));
      if (!ok) return false;
    }
    return true;
  });
}

function applySort(rows: TaskRow[], sortField: SortField, sortDir: "asc" | "desc"): TaskRow[] {
  if (sortField === "default") return [...rows];
  return [...rows].sort((a, b) => {
    let cmp = 0;
    if (sortField === "dueDate") {
      const av = a.task.dueDate ?? "9999-99-99";
      const bv = b.task.dueDate ?? "9999-99-99";
      cmp = av < bv ? -1 : av > bv ? 1 : 0;
    } else if (sortField === "priority") {
      cmp = (PRIORITY_ORDER[a.task.priority] ?? 4) - (PRIORITY_ORDER[b.task.priority] ?? 4);
    } else if (sortField === "title") {
      cmp = a.task.title.localeCompare(b.task.title);
    } else if (sortField === "updatedAt") {
      const av = a.task.updatedAt ?? a.task.createdAt ?? "";
      const bv = b.task.updatedAt ?? b.task.createdAt ?? "";
      cmp = av < bv ? -1 : av > bv ? 1 : 0;
    }
    return sortDir === "asc" ? cmp : -cmp;
  });
}

// ── Filter panel ──────────────────────────────────────────────────────────────

const DUEDATE_OPTIONS = [
  { value: "overdue", label: "Overdue" },
  { value: "today", label: "Today" },
  { value: "this_week", label: "This week" },
  { value: "no_date", label: "No date" },
];

function FilterPanel({ filters, onFilters, onClose }: {
  filters: Filters; onFilters: (f: Filters) => void; onClose: () => void;
}) {
  const togglePriority = (p: string) => {
    const arr = filters.priorities;
    onFilters({ ...filters, priorities: arr.includes(p) ? arr.filter(v => v !== p) : [...arr, p] });
  };
  const toggleDue = (d: string) => {
    const arr = filters.dueDates;
    onFilters({ ...filters, dueDates: arr.includes(d) ? arr.filter(v => v !== d) : [...arr, d] });
  };
  const hasAny = filters.priorities.length > 0 || filters.dueDates.length > 0;

  return (
    <div style={{ padding: "10px 16px", background: "var(--bg-elevated)", borderBottom: "1px solid var(--border)", display: "flex", gap: "20px", alignItems: "flex-start", flexWrap: "wrap" }}>
      <div>
        <div style={{ fontSize: "11px", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: "6px" }}>Priority</div>
        <div style={{ display: "flex", gap: "4px" }}>
          {Object.keys(PRIORITY_COLORS).map(p => (
            <button key={p} onClick={() => togglePriority(p)} style={{
              padding: "2px 8px", borderRadius: "10px", fontSize: "11px", cursor: "pointer",
              border: `1px solid ${PRIORITY_COLORS[p] ?? "#9ca3af"}`,
              background: filters.priorities.includes(p) ? (PRIORITY_COLORS[p] ?? "#9ca3af") + "33" : "transparent",
              color: PRIORITY_COLORS[p] ?? "#9ca3af", textTransform: "capitalize",
            }}>{p}</button>
          ))}
        </div>
      </div>
      <div>
        <div style={{ fontSize: "11px", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: "6px" }}>Due date</div>
        <div style={{ display: "flex", gap: "4px" }}>
          {DUEDATE_OPTIONS.map(o => (
            <button key={o.value} onClick={() => toggleDue(o.value)} style={{
              padding: "2px 8px", borderRadius: "10px", fontSize: "11px", cursor: "pointer",
              border: "1px solid var(--border)",
              background: filters.dueDates.includes(o.value) ? "var(--accent-subtle, #eff6ff)" : "transparent",
              color: filters.dueDates.includes(o.value) ? "var(--accent)" : "var(--text-secondary)",
            }}>{o.label}</button>
          ))}
        </div>
      </div>
      {hasAny && (
        <button onClick={() => onFilters({ priorities: [], dueDates: [] })} style={{ alignSelf: "flex-end", padding: "2px 8px", fontSize: "12px", background: "none", border: "1px solid var(--border)", borderRadius: "4px", cursor: "pointer", color: "var(--text-muted)" }}>Clear all</button>
      )}
      <button onClick={onClose} style={{ marginLeft: "auto", alignSelf: "flex-start", background: "none", border: "none", cursor: "pointer", fontSize: "16px", color: "var(--text-muted)", padding: "0" }}>×</button>
    </div>
  );
}

// ── Small popover helper ──────────────────────────────────────────────────────

function useOutsideClose(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, onClose]);
  return ref;
}

const POPOVER: React.CSSProperties = {
  position: "absolute", top: "calc(100% + 4px)", right: 0, zIndex: 300,
  background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "8px",
  boxShadow: "0 8px 24px rgba(0,0,0,0.12)", minWidth: "190px", padding: "4px",
};
const MENU_ITEM: React.CSSProperties = {
  display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px",
  width: "100%", padding: "7px 12px", background: "none", border: "none",
  cursor: "pointer", fontSize: "13px", borderRadius: "4px", color: "var(--text-primary)", textAlign: "left",
};
const MENU_LABEL: React.CSSProperties = {
  fontSize: "10.5px", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase",
  letterSpacing: "0.05em", padding: "6px 12px 4px",
};

/** Column visibility, shared by the toolbar's Options and the header's "+". */
function ColumnOptions({ visible, onToggle, completedScope, onLoadAllCompleted }: {
  visible: MyTaskColumn[]; onToggle: (c: MyTaskColumn) => void;
  completedScope: CompletedScope; onLoadAllCompleted: () => void;
}) {
  return (
    <div style={POPOVER} role="menu">
      <div style={MENU_LABEL}>Columns</div>
      {MY_TASK_COLUMNS.map(c => (
        <label key={c.key} style={{ ...MENU_ITEM, justifyContent: "flex-start", cursor: "pointer" }}>
          <input type="checkbox" checked={visible.includes(c.key)} onChange={() => onToggle(c.key)} style={{ accentColor: "var(--accent)" }} />
          {c.label}
        </label>
      ))}
      <div style={{ borderTop: "1px solid var(--border)", margin: "4px 0" }} />
      <div style={MENU_LABEL}>Completed tasks</div>
      <button
        style={{ ...MENU_ITEM, color: completedScope === "all" ? "var(--text-muted)" : "var(--text-primary)" }}
        disabled={completedScope === "all"}
        onClick={onLoadAllCompleted}
      >
        {completedScope === "all" ? "Showing all completed" : `Last ${RECENT_COMPLETED_DAYS} days · load all`}
      </button>
    </div>
  );
}

// ── Row menu ──────────────────────────────────────────────────────────────────

function RowMenu({ row, visible, onToggle }: { row: TaskRow; visible: boolean; onToggle: (id: string, status: string) => void }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useOutsideClose(open, close);
  const router = useRouter();
  const href = taskHref(row.task.projectId, row.task.id);
  const done = row.task.status === "completed";

  const copy = async () => {
    const url = `${window.location.origin}${withBase(href)}`;
    try { await navigator.clipboard.writeText(url); } catch { window.prompt("Copy this link", url); }
    setCopied(true);
    setTimeout(() => { setCopied(false); setOpen(false); }, 900);
  };

  return (
    <div ref={ref} style={{ position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }} onClick={e => e.stopPropagation()}>
      <button
        aria-label="Task actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
        style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: "13px", padding: "2px 4px", visibility: visible || open ? "visible" : "hidden" }}
      >···</button>
      {open && (
        <div style={{ ...POPOVER, minWidth: "180px" }} role="menu">
          <button role="menuitem" style={MENU_ITEM} onClick={() => { setOpen(false); router.push(href); }}>Open</button>
          <button role="menuitem" style={MENU_ITEM} onClick={() => { setOpen(false); onToggle(row.task.id, row.task.status); }}>
            {done ? "Mark incomplete" : "Mark complete"}
          </button>
          <button role="menuitem" style={MENU_ITEM} onClick={copy}>{copied ? "Link copied" : "Copy link"}</button>
        </div>
      )}
    </div>
  );
}

// ── Task row ──────────────────────────────────────────────────────────────────

function TaskItem({
  row, onToggle, subtasks, columns,
}: {
  row: TaskRow; onToggle: (id: string, status: string) => void; subtasks: TaskRow[]; columns: MyTaskColumn[];
}) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  const done = row.task.status === "completed";
  const isOverdue = row.task.dueDate && !done && isBefore(parseISO(row.task.dueDate), startOfDay(new Date()));
  const isNew = Date.now() - new Date(row.task.createdAt).getTime() < 24 * 60 * 60 * 1000;
  const hasSubtasks = subtasks.length > 0 || row.subtaskCount > 0;
  const grid = gridTemplate(columns);
  const href = taskHref(row.task.projectId, row.task.id);
  const show = (c: MyTaskColumn) => columns.includes(c);

  return (
    <>
      <div
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        // The whole row opens the task; buttons inside stop the click.
        onClick={() => router.push(href)}
        style={{
          display: "grid", gridTemplateColumns: grid,
          alignItems: "center", minHeight: "36px",
          borderBottom: "1px solid var(--border)",
          background: hovered ? "var(--panel-hover)" : "transparent",
          opacity: done ? 0.55 : 1, cursor: "pointer",
        }}
      >
        {/* Blue dot */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
          {isNew && !done && (
            <div title="Assigned in the last day" style={{ width: "7px", height: "7px", borderRadius: "50%", background: "#2563eb" }} />
          )}
        </div>

        {/* Checkbox */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }} onClick={e => e.stopPropagation()}>
          <Checkbox done={done} onToggle={() => onToggle(row.task.id, row.task.status)} />
        </div>

        {/* Expand arrow */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }} onClick={e => e.stopPropagation()}>
          {hasSubtasks && (
            <button
              onClick={() => setExpanded(x => !x)}
              aria-label={expanded ? "Hide subtasks" : "Show subtasks"}
              style={{
                background: "none", border: "none", cursor: "pointer", padding: 0,
                color: "var(--text-muted)", fontSize: "9px", lineHeight: 1,
                transform: expanded ? "rotate(90deg)" : "rotate(0deg)",
                transition: "transform 0.12s",
              }}
            >▶</button>
          )}
        </div>

        {/* Name */}
        <div style={{ display: "flex", alignItems: "center", gap: "5px", padding: "0 8px", overflow: "hidden" }}>
          <Link
            href={href}
            onClick={e => e.stopPropagation()}
            style={{
              fontSize: "13px", color: "var(--text-primary)",
              overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
              textDecoration: done ? "line-through" : "none", flexShrink: 1, minWidth: 0,
            }}
          >{row.task.title}</Link>
          {row.commentCount > 0 && (
            <span style={{ fontSize: "10px", color: "var(--text-muted)", flexShrink: 0, display: "flex", alignItems: "center", gap: "2px" }}>
              💬 {row.commentCount}
            </span>
          )}
          {(row.attachmentCount ?? 0) > 0 && (
            <span style={{ fontSize: "10px", color: "var(--text-muted)", flexShrink: 0, display: "flex", alignItems: "center", gap: "2px" }}>
              📎 {row.attachmentCount}
            </span>
          )}
          {row.subtaskCount > 0 && (
            <span style={{ fontSize: "10px", color: "var(--text-muted)", flexShrink: 0 }}>↳ {row.subtaskCount}</span>
          )}
        </div>

        {show("dueDate") && (
          <div style={{ padding: "0 8px", fontSize: "12px", color: isOverdue ? "#ef4444" : row.task.dueDate ? "var(--text-secondary)" : "var(--text-muted)" }}>
            {row.task.dueDate ? format(parseISO(row.task.dueDate), "MMM d") : ""}
          </div>
        )}

        {show("collaborators") && (
          <div style={{ padding: "0 8px" }}>
            <AvatarStack assignees={row.assignees} />
          </div>
        )}

        {show("project") && (
          <div style={{ padding: "0 8px", overflow: "hidden" }}>
            <span style={{
              display: "inline-flex", alignItems: "center", gap: "4px",
              padding: "2px 7px", borderRadius: "10px", fontSize: "11px",
              background: `${row.projectColor}22`, color: row.projectColor,
              border: `1px solid ${row.projectColor}44`,
              maxWidth: "128px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
            }}>
              <span style={{ width: "5px", height: "5px", borderRadius: "50%", background: row.projectColor, flexShrink: 0 }} />
              {row.projectName}
            </span>
          </div>
        )}

        {show("priority") && (
          <div style={{ padding: "0 8px" }}>
            {row.task.priority && row.task.priority !== "none"
              ? <PriorityBadge priority={row.task.priority} />
              : <span style={{ color: "var(--text-muted)", fontSize: "12px" }}>—</span>}
          </div>
        )}

        {/* More */}
        <RowMenu row={row} visible={hovered} onToggle={onToggle} />
      </div>

      {/* Subtask rows */}
      {expanded && subtasks.map(sub => (
        <div
          key={sub.task.id}
          onClick={() => router.push(taskHref(sub.task.projectId, sub.task.id))}
          style={{
            display: "grid", gridTemplateColumns: grid,
            alignItems: "center", minHeight: "32px",
            borderBottom: "1px solid var(--border)",
            paddingLeft: "28px",
            opacity: sub.task.status === "completed" ? 0.5 : 1,
            background: "transparent", cursor: "pointer",
          }}
        >
          <div />
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }} onClick={e => e.stopPropagation()}>
            <Checkbox done={sub.task.status === "completed"} onToggle={() => onToggle(sub.task.id, sub.task.status)} />
          </div>
          <div />
          <div style={{ display: "flex", alignItems: "center", gap: "5px", padding: "0 8px", overflow: "hidden" }}>
            <span style={{
              fontSize: "12.5px", color: "var(--text-secondary)",
              overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
              textDecoration: sub.task.status === "completed" ? "line-through" : "none",
              minWidth: 0,
            }}>{sub.task.title}</span>
          </div>
          {show("dueDate") && (
            <div style={{ padding: "0 8px", fontSize: "11px", color: "var(--text-muted)" }}>
              {sub.task.dueDate ? format(parseISO(sub.task.dueDate), "MMM d") : ""}
            </div>
          )}
          {MY_TASK_COLUMNS.filter(c => c.key !== "dueDate" && show(c.key)).map(c => <div key={c.key} />)}
          <RowMenu row={sub} visible onToggle={onToggle} />
        </div>
      ))}
    </>
  );
}

// ── Group ─────────────────────────────────────────────────────────────────────

function Group({
  name, rows, subtasksByParent, onToggle, columns, showHeader,
}: {
  name: string; rows: TaskRow[]; subtasksByParent: Map<string, TaskRow[]>;
  onToggle: (id: string, status: string) => void; columns: MyTaskColumn[]; showHeader: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const getSubtasks = (taskId: string) => subtasksByParent.get(taskId) ?? [];

  return (
    <div>
      {showHeader && (
        <div style={{
          display: "flex", alignItems: "center", gap: "8px",
          padding: "5px 12px 5px 8px",
          background: "var(--bg-elevated)",
          position: "sticky", top: "30px", zIndex: 9,
          borderBottom: "1px solid var(--border)",
        }}>
          <button
            onClick={() => setCollapsed(c => !c)}
            aria-label={collapsed ? `Expand ${name}` : `Collapse ${name}`}
            style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: "11px", padding: "0 2px", flexShrink: 0, transform: collapsed ? "rotate(-90deg)" : "rotate(0deg)", transition: "transform 0.1s" }}
          >▾</button>
          <span style={{ fontSize: "13px", fontWeight: 600, color: "var(--text-primary)" }}>{name}</span>
          <span style={{ fontSize: "11px", color: "var(--text-muted)", background: "var(--panel-hover)", padding: "1px 6px", borderRadius: "10px" }}>
            {rows.filter(r => r.task.status !== "completed").length}
          </span>
        </div>
      )}
      {!collapsed && rows.map(row => (
        <TaskItem key={row.task.id} row={row} onToggle={onToggle} subtasks={getSubtasks(row.task.id)} columns={columns} />
      ))}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

const COLUMNS_STORAGE_KEY = "pm.myTasks.columns";
const GROUP_STORAGE_KEY = "pm.myTasks.group";
const DEFAULT_COLUMNS: MyTaskColumn[] = ["dueDate", "collaborators", "project", "priority"];

export default function MyTasksPage() {
  const [rows, setRows] = useState<TaskRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<{ id: string } | null>(null);
  const [activeTab, setActiveTab] = useState<ViewTab>("list");
  const [sortField, setSortField] = useState<SortField>("default");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [filters, setFilters] = useState<Filters>({ priorities: [], dueDates: [] });
  const [showFilter, setShowFilter] = useState(false);
  const [showSort, setShowSort] = useState(false);
  const [showGroup, setShowGroup] = useState(false);
  const [optionsAt, setOptionsAt] = useState<"toolbar" | "header" | null>(null);
  const [showSearch, setShowSearch] = useState(false);
  const [query, setQuery] = useState("");
  const [showNewTask, setShowNewTask] = useState(false);
  const [groupMode, setGroupMode] = useState<GroupMode>("section");
  const [columns, setColumns] = useState<MyTaskColumn[]>(DEFAULT_COLUMNS);
  const [notice, setNotice] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const closeSort = useCallback(() => setShowSort(false), []);
  const closeGroup = useCallback(() => setShowGroup(false), []);
  const closeOptions = useCallback(() => setOptionsAt(null), []);
  const sortRef = useOutsideClose(showSort, closeSort);
  const groupRef = useOutsideClose(showGroup, closeGroup);
  const optionsRef = useOutsideClose(optionsAt === "toolbar", closeOptions);
  const headerOptionsRef = useOutsideClose(optionsAt === "header", closeOptions);

  // Remembered per browser: which columns are on, and how the list is grouped.
  useEffect(() => {
    try {
      const c = JSON.parse(localStorage.getItem(COLUMNS_STORAGE_KEY) ?? "null");
      if (Array.isArray(c)) setColumns(c.filter((k): k is MyTaskColumn => MY_TASK_COLUMNS.some(m => m.key === k)));
      const g = localStorage.getItem(GROUP_STORAGE_KEY);
      if (g && GROUP_OPTIONS.some(o => o.value === g)) setGroupMode(g as GroupMode);
    } catch { /* private mode etc. */ }
  }, []);
  const toggleColumn = (c: MyTaskColumn) => {
    setColumns(prev => {
      const next = prev.includes(c) ? prev.filter(x => x !== c) : MY_TASK_COLUMNS.map(m => m.key).filter(k => k === c || prev.includes(k));
      try { localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  };
  const chooseGroup = (g: GroupMode) => {
    setGroupMode(g);
    setShowGroup(false);
    try { localStorage.setItem(GROUP_STORAGE_KEY, g); } catch { /* ignore */ }
  };

  useEffect(() => {
    apiFetch("/api/pm/me").then(r => r.ok ? r.json() : null).then(d => { if (d?.id) setMe({ id: d.id }); }).catch(() => {});
  }, []);

  // Open tasks and the last month's completed ones unless asked for all —
  // see lib/pm/completed-scope.ts.
  const [completedScope, setCompletedScope] = useState<CompletedScope>("recent");
  const loadTasks = useCallback(() => {
    return apiFetch(`/api/pm/tasks/my?completed=${completedScope}`)
      .then(r => r.json())
      .then((d: { tasks: TaskRow[] }) => { setRows(d.tasks ?? []); setLoading(false); })
      .catch(() => setLoading(false));
  }, [completedScope]);

  useEffect(() => { loadTasks(); }, [loadTasks]);

  const flash = (msg: string) => { setNotice(msg); setTimeout(() => setNotice(null), 3000); };

  const toggleComplete = useCallback(async (taskId: string, status: string) => {
    const res = status === "completed"
      ? await apiFetch(`/api/pm/tasks/${taskId}/reopen`, { method: "POST" })
      : await apiFetch(`/api/pm/tasks/${taskId}/complete`, { method: "POST" });
    if (!res.ok) flash("Could not update the task.");
    loadTasks();
  }, [loadTasks]);

  /** Board drag: optimistic, rolled back if any request fails. */
  const moveStatus = useCallback(async (row: TaskRow, to: BoardStatus) => {
    const from = row.task.status;
    const steps = statusMoveRequests(row.task.id, from, to);
    if (steps.length === 0) return;
    setRows(prev => prev.map(r => r.task.id === row.task.id ? { ...r, task: { ...r.task, status: to } } : r));
    for (const s of steps) {
      const res = await apiFetch(s.path, {
        method: s.method,
        headers: s.body ? { "Content-Type": "application/json" } : undefined,
        body: s.body ? JSON.stringify(s.body) : undefined,
      });
      if (!res.ok) {
        setRows(prev => prev.map(r => r.task.id === row.task.id ? { ...r, task: { ...r.task, status: from } } : r));
        flash("Could not change the task's status.");
        loadTasks();
        return;
      }
    }
    loadTasks();
  }, [loadTasks]);

  // Built once per load. Each section used to scan every row for every row
  // it drew — quadratic, and ~95M comparisons for the busiest person's list.
  const subtasksByParent = useMemo(() => {
    const m = new Map<string, TaskRow[]>();
    for (const r of rows) {
      const p = r.task.parentTaskId;
      if (!p) continue;
      const list = m.get(p);
      if (list) list.push(r); else m.set(p, [r]);
    }
    return m;
  }, [rows]);

  // Filters, search and sort apply to every view; the list also hides
  // subtasks at the top level (they open under their parent).
  const visibleRows = useMemo(
    () => applySort(applyFilters(rows, filters).filter(r => matchesSearch(r, query)), sortField, sortDir),
    [rows, filters, query, sortField, sortDir],
  );
  const topLevel = visibleRows.filter(r => !r.task.parentTaskId);
  const groups = groupRows(topLevel, groupMode);

  const viewTabs: { key: ViewTab; label: string }[] = [
    { key: "list", label: "List" },
    { key: "board", label: "Board" },
    { key: "calendar", label: "Calendar" },
    { key: "files", label: "Files" },
  ];

  const SORT_OPT: { label: string; value: SortField }[] = [
    { label: "Default", value: "default" },
    { label: "Due date", value: "dueDate" },
    { label: "Priority", value: "priority" },
    { label: "Name (A–Z)", value: "title" },
    { label: "Last modified", value: "updatedAt" },
  ];

  const tbtn = (active?: boolean): React.CSSProperties => ({
    padding: "5px 10px", fontSize: "12px",
    background: active ? "var(--accent-subtle, #eff6ff)" : "none",
    border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
    borderRadius: "5px", cursor: "pointer",
    color: active ? "var(--accent)" : "var(--text-secondary)",
    display: "flex", alignItems: "center", gap: "4px", whiteSpace: "nowrap",
  });

  const hasActiveFilter = filters.priorities.length > 0 || filters.dueDates.length > 0;
  const hasActiveSort = sortField !== "default";
  const hasQuery = query.trim().length > 0;
  const grid = gridTemplate(columns);

  const loadAllCompleted = () => { setLoading(true); setCompletedScope("all"); setOptionsAt(null); };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      {/* Page header */}
      <div style={{ padding: "16px 24px 0", borderBottom: "1px solid var(--border)", background: "var(--bg-elevated)", flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "12px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <h1 style={{ fontSize: "20px", fontWeight: 700, color: "var(--text-primary)" }}>My tasks</h1>
          </div>
          {notice && <span role="status" style={{ fontSize: "12px", color: "var(--negative, #bf2434)" }}>{notice}</span>}
        </div>

        {/* Tab bar + toolbar */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: "0" }} role="tablist">
            {viewTabs.map(tab => (
              <button key={tab.key} role="tab" aria-selected={activeTab === tab.key} onClick={() => setActiveTab(tab.key)} style={{
                padding: "8px 14px", fontSize: "13px", background: "none", border: "none", cursor: "pointer",
                color: activeTab === tab.key ? "var(--accent)" : "var(--text-muted)",
                borderBottom: activeTab === tab.key ? "2px solid var(--accent)" : "2px solid transparent",
                marginBottom: "-1px", fontWeight: activeTab === tab.key ? 500 : 400,
              }}>{tab.label}</button>
            ))}
          </div>

          {/* Toolbar */}
          <div style={{ display: "flex", gap: "4px", paddingBottom: "8px", position: "relative", alignItems: "center" }}>
            <button onClick={() => setShowNewTask(true)} style={{ padding: "5px 12px", fontSize: "12px", background: "var(--accent)", color: "white", border: "none", borderRadius: "5px", cursor: "pointer", display: "flex", alignItems: "center", gap: "4px", fontWeight: 500 }}>
              <span style={{ fontSize: "14px" }}>+</span> Add task <span style={{ fontSize: "10px", opacity: 0.7 }}>▾</span>
            </button>
            <button onClick={() => setShowFilter(f => !f)} style={tbtn(hasActiveFilter || showFilter)}>
              Filter{hasActiveFilter ? ` (${filters.priorities.length + filters.dueDates.length})` : ""}
            </button>
            <div style={{ position: "relative" }} ref={sortRef}>
              <button onClick={() => setShowSort(s => !s)} style={tbtn(hasActiveSort)}>
                Sort{hasActiveSort ? (sortDir === "asc" ? " ▲" : " ▼") : ""}
              </button>
              {showSort && (
                <div style={{ ...POPOVER, minWidth: "160px" }} role="menu">
                  {SORT_OPT.map(o => (
                    <button key={o.value} onClick={() => {
                      if (sortField === o.value && o.value !== "default") {
                        setSortDir(d => d === "asc" ? "desc" : "asc");
                      } else {
                        setSortField(o.value); setSortDir("asc");
                      }
                      setShowSort(false);
                    }} style={{ ...MENU_ITEM, color: sortField === o.value ? "var(--accent)" : "var(--text-primary)" }}>
                      {o.label}
                      {sortField === o.value && o.value !== "default" && (
                        <span style={{ fontSize: "10px" }}>{sortDir === "asc" ? "▲" : "▼"}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div style={{ position: "relative" }} ref={groupRef}>
              <button onClick={() => setShowGroup(s => !s)} style={tbtn(groupMode !== "section")} aria-haspopup="menu" aria-expanded={showGroup}>
                Group{groupMode !== "section" ? `: ${GROUP_OPTIONS.find(o => o.value === groupMode)?.label}` : ""}
              </button>
              {showGroup && (
                <div style={{ ...POPOVER, minWidth: "160px" }} role="menu">
                  <div style={MENU_LABEL}>Group by</div>
                  {GROUP_OPTIONS.map(o => (
                    <button key={o.value} role="menuitemradio" aria-checked={groupMode === o.value} onClick={() => chooseGroup(o.value)}
                      style={{ ...MENU_ITEM, color: groupMode === o.value ? "var(--accent)" : "var(--text-primary)" }}>
                      {o.label}
                      {groupMode === o.value && <span style={{ fontSize: "11px" }}>✓</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div style={{ position: "relative" }} ref={optionsRef}>
              <button onClick={() => setOptionsAt(o => o === "toolbar" ? null : "toolbar")} style={tbtn(optionsAt === "toolbar")} aria-haspopup="menu" aria-expanded={optionsAt === "toolbar"}>
                Options
              </button>
              {optionsAt === "toolbar" && (
                <ColumnOptions visible={columns} onToggle={toggleColumn} completedScope={completedScope} onLoadAllCompleted={loadAllCompleted} />
              )}
            </div>
            {showSearch ? (
              <input
                ref={searchRef}
                autoFocus
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => { if (e.key === "Escape") { setQuery(""); setShowSearch(false); } }}
                onBlur={() => { if (!query.trim()) setShowSearch(false); }}
                placeholder="Search my tasks…"
                aria-label="Search my tasks"
                style={{ padding: "5px 10px", fontSize: "12px", border: "1px solid var(--accent)", borderRadius: "5px", background: "var(--bg)", color: "var(--text-primary)", outline: "none", width: "180px" }}
              />
            ) : (
              <button onClick={() => { setShowSearch(true); setTimeout(() => searchRef.current?.focus(), 0); }} style={tbtn(hasQuery)} aria-label="Search my tasks" title="Search my tasks">🔍</button>
            )}
            {hasQuery && showSearch && (
              <button onClick={() => { setQuery(""); setShowSearch(false); }} aria-label="Clear search" style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: "15px" }}>×</button>
            )}
          </div>
        </div>
      </div>

      {/* Filter panel */}
      {showFilter && activeTab !== "files" && (
        <FilterPanel filters={filters} onFilters={setFilters} onClose={() => setShowFilter(false)} />
      )}

      {/* Content */}
      <div style={{ flex: 1, overflow: "auto" }}>
        {activeTab === "list" && (
          <>
            {/* Column headers */}
            <div style={{
              display: "grid", gridTemplateColumns: grid,
              alignItems: "center", minHeight: "30px",
              borderBottom: "1px solid var(--border)",
              background: "var(--bg-elevated)",
              position: "sticky", top: 0, zIndex: 10,
            }}>
              <div />
              <div />
              <div />
              {[
                { key: "name", label: "Name", field: "title" as SortField },
                ...MY_TASK_COLUMNS.filter(c => columns.includes(c.key)).map(c => ({
                  key: c.key, label: c.label,
                  field: c.key === "dueDate" ? "dueDate" as SortField : c.key === "priority" ? "priority" as SortField : undefined,
                })),
              ].map(col => (
                <div
                  key={col.key}
                  onClick={col.field ? () => {
                    if (sortField === col.field) setSortDir(d => d === "asc" ? "desc" : "asc");
                    else { setSortField(col.field!); setSortDir("asc"); }
                  } : undefined}
                  style={{
                    fontSize: "11px", fontWeight: 600, color: "var(--text-muted)",
                    textTransform: "uppercase", letterSpacing: "0.04em",
                    padding: "0 8px", cursor: col.field ? "pointer" : "default",
                    userSelect: "none", display: "flex", alignItems: "center", gap: "3px",
                    whiteSpace: "nowrap", overflow: "hidden",
                  }}
                >
                  {col.label}
                  {col.field && sortField === col.field && (
                    <span style={{ fontSize: "9px" }}>{sortDir === "asc" ? "▲" : "▼"}</span>
                  )}
                </div>
              ))}
              <div style={{ position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }} ref={headerOptionsRef}>
                <button
                  onClick={() => setOptionsAt(o => o === "header" ? null : "header")}
                  style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: "14px", padding: 0, display: "flex", alignItems: "center", justifyContent: "center" }}
                  title="Show or hide columns"
                  aria-label="Show or hide columns"
                  aria-haspopup="menu"
                  aria-expanded={optionsAt === "header"}
                >+</button>
                {optionsAt === "header" && (
                  <ColumnOptions visible={columns} onToggle={toggleColumn} completedScope={completedScope} onLoadAllCompleted={loadAllCompleted} />
                )}
              </div>
            </div>

            {loading ? (
              <div style={{ padding: "32px", color: "var(--text-muted)", textAlign: "center" }}>Loading...</div>
            ) : groups.length === 0 ? (
              <div style={{ padding: "60px 24px", textAlign: "center", color: "var(--text-muted)" }}>
                <div style={{ fontSize: "32px", marginBottom: "12px" }}>✓</div>
                <div style={{ fontSize: "15px", fontWeight: 500, color: "var(--text-primary)", marginBottom: "6px" }}>
                  {hasActiveFilter || hasQuery ? "No tasks match" : "You're all caught up!"}
                </div>
                <div style={{ fontSize: "13px" }}>
                  {hasActiveFilter || hasQuery ? "Try clearing your filters or search." : "No tasks assigned to you yet."}
                </div>
              </div>
            ) : (
              groups.map(g => (
                <Group
                  key={`${groupMode}:${g.key}`} name={g.label}
                  rows={g.rows} subtasksByParent={subtasksByParent}
                  onToggle={toggleComplete} columns={columns}
                  showHeader={groupMode !== "none"}
                />
              ))
            )}
            {!loading && completedScope !== "all" && (
              <div style={{ padding: "12px 24px", display: "flex", alignItems: "center", gap: "10px", fontSize: "12.5px", color: "var(--text-muted)" }}>
                <span>Showing tasks completed in the last {RECENT_COMPLETED_DAYS} days.</span>
                <button
                  onClick={loadAllCompleted}
                  style={{ padding: "4px 10px", border: "1px solid var(--border)", borderRadius: "6px", background: "var(--bg)", color: "var(--text-secondary)", fontSize: "12.5px", cursor: "pointer" }}
                >
                  Load all completed tasks
                </button>
              </div>
            )}
          </>
        )}

        {activeTab === "board" && (
          loading
            ? <div style={{ padding: "32px", color: "var(--text-muted)", textAlign: "center" }}>Loading...</div>
            : <MyTasksBoard rows={visibleRows} onMove={moveStatus} />
        )}

        {activeTab === "calendar" && (
          loading
            ? <div style={{ padding: "32px", color: "var(--text-muted)", textAlign: "center" }}>Loading...</div>
            : <MyTasksCalendar rows={visibleRows} />
        )}

        {activeTab === "files" && <MyTasksFiles query={query} />}
      </div>

      {showNewTask && (
        <NewTaskModal
          assigneeId={me?.id}
          onClose={() => setShowNewTask(false)}
          onCreated={() => {
            // Created pre-assigned to me, so it appears in this list.
            setShowNewTask(false);
            loadTasks();
          }}
        />
      )}
    </div>
  );
}
