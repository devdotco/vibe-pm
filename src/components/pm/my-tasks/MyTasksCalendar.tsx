"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { localDateKey, taskHref } from "@/lib/pm/my-tasks";

export interface CalendarRow {
  task: { id: string; title: string; status: string; priority: string; dueDate: string | null; projectId: string };
  projectName: string; projectColor: string;
}

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MAX_PER_DAY = 4;

/**
 * A month grid of the person's tasks across every project, laid out like the
 * project Calendar view. Each chip carries its project's colour; tasks with
 * no due date are listed under the grid.
 */
export function MyTasksCalendar({ rows }: { rows: CalendarRow[] }) {
  const [cursor, setCursor] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [expandedDay, setExpandedDay] = useState<string | null>(null);

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const first = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const startDow = first.getDay();
  const cells = Math.ceil((startDow + daysInMonth) / 7) * 7;
  const days = Array.from({ length: cells }, (_, i) => new Date(year, month, 1 - startDow + i));
  const today = localDateKey(new Date());

  const byDate = useMemo(() => {
    const m = new Map<string, CalendarRow[]>();
    for (const r of rows) {
      if (!r.task.dueDate) continue;
      const k = r.task.dueDate.slice(0, 10);
      const list = m.get(k);
      if (list) list.push(r); else m.set(k, [r]);
    }
    return m;
  }, [rows]);
  const noDate = rows.filter(r => !r.task.dueDate);

  const shift = (n: number) => setCursor(new Date(year, month + n, 1));
  const navBtn: React.CSSProperties = { padding: "4px 10px", border: "1px solid var(--border)", borderRadius: "4px", background: "var(--bg)", cursor: "pointer", color: "var(--text-primary)", fontSize: "14px" };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div style={{ padding: "12px 20px", display: "flex", alignItems: "center", gap: "10px", borderBottom: "1px solid var(--border)", background: "var(--bg)", flexShrink: 0 }}>
        <button onClick={() => shift(-1)} style={navBtn} aria-label="Previous month">‹</button>
        <span style={{ fontSize: "15px", fontWeight: 600, color: "var(--text-primary)", minWidth: "180px", textAlign: "center" }}>
          {cursor.toLocaleDateString("en-US", { month: "long", year: "numeric" })}
        </span>
        <button onClick={() => shift(1)} style={navBtn} aria-label="Next month">›</button>
        <button onClick={() => { const d = new Date(); setCursor(new Date(d.getFullYear(), d.getMonth(), 1)); }} style={{ ...navBtn, fontSize: "12px", color: "var(--text-muted)", padding: "4px 12px" }}>Today</button>
      </div>

      <div style={{ flex: 1, overflow: "auto" }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", borderBottom: "1px solid var(--border)", background: "var(--bg-elevated)", position: "sticky", top: 0, zIndex: 1 }}>
          {DOW.map(d => (
            <div key={d} style={{ padding: "8px", textAlign: "center", fontSize: "11px", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.05em" }}>{d}</div>
          ))}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)" }}>
          {days.map((day, i) => {
            const key = localDateKey(day);
            const isToday = key === today;
            const inMonth = day.getMonth() === month;
            const list = byDate.get(key) ?? [];
            const showAll = expandedDay === key;
            return (
              <div key={key} style={{
                minHeight: "104px", padding: "6px 8px",
                borderRight: i % 7 < 6 ? "1px solid var(--border)" : "none",
                borderBottom: "1px solid var(--border)",
                background: isToday ? "var(--accent-subtle)" : "var(--bg)",
                opacity: inMonth ? 1 : 0.45,
              }}>
                <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "4px", fontSize: "12px", color: isToday ? "var(--accent)" : "var(--text-muted)", fontWeight: isToday ? 700 : 400 }}>
                  {isToday ? (
                    <span style={{ width: "20px", height: "20px", borderRadius: "50%", background: "var(--accent)", color: "white", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "11px" }}>{day.getDate()}</span>
                  ) : day.getDate()}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                  {(showAll ? list : list.slice(0, MAX_PER_DAY)).map(r => <Chip key={r.task.id} row={r} />)}
                  {list.length > MAX_PER_DAY && (
                    <button onClick={() => setExpandedDay(showAll ? null : key)} style={{ fontSize: "10.5px", color: "var(--accent)", background: "none", border: "none", padding: "0 2px", textAlign: "left", cursor: "pointer" }}>
                      {showAll ? "Show less" : `+${list.length - MAX_PER_DAY} more`}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {noDate.length > 0 && (
          <div style={{ padding: "12px 16px", background: "var(--bg-elevated)" }}>
            <div style={{ fontSize: "11px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "8px", textTransform: "uppercase" }}>
              No date: {noDate.length} task{noDate.length !== 1 ? "s" : ""}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
              {noDate.map(r => <Chip key={r.task.id} row={r} inline />)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Chip({ row, inline }: { row: CalendarRow; inline?: boolean }) {
  const done = row.task.status === "completed";
  return (
    <Link
      href={taskHref(row.task.projectId, row.task.id)}
      title={`${row.task.title} · ${row.projectName}`}
      style={{
        display: "block", padding: inline ? "3px 8px" : "2px 5px", borderRadius: "3px",
        background: `${row.projectColor}22`, borderLeft: `3px solid ${row.projectColor}`,
        fontSize: inline ? "12px" : "11px", color: "var(--text-primary)", textDecoration: done ? "line-through" : "none",
        opacity: done ? 0.6 : 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
        maxWidth: inline ? "260px" : "100%",
      }}
    >
      {row.task.title}
    </Link>
  );
}
