"use client";

import {
  DndContext, DragOverlay, PointerSensor, KeyboardSensor, useSensor, useSensors, useDraggable, useDroppable,
  type DragEndEvent, type DragStartEvent,
} from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { format, parseISO } from "date-fns";
import { PriorityDot } from "@/components/pm/PriorityBadge";
import { BOARD_COLUMNS, boardColumnFor, taskHref, dueBucket, type BoardStatus } from "@/lib/pm/my-tasks";

export interface BoardRow {
  task: { id: string; title: string; status: string; priority: string; dueDate: string | null; projectId: string };
  projectName: string; projectColor: string;
}

/**
 * My Tasks as a board: one column per status, across every project. Dragging
 * a card to another column changes its status (the parent does the request
 * and rolls back on failure). Clicking a card opens the task.
 */
export function MyTasksBoard<T extends BoardRow>({ rows, onMove }: {
  rows: T[];
  onMove: (row: T, to: BoardStatus) => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor),
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const active = activeId ? rows.find(r => r.task.id === activeId) ?? null : null;

  const onDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id));
  const onDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    const to = e.over?.id as BoardStatus | undefined;
    const row = rows.find(r => r.task.id === e.active.id);
    if (!to || !row || boardColumnFor(row.task.status) === to) return;
    onMove(row, to);
  };

  return (
    <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActiveId(null)}>
      <div style={{ display: "flex", gap: "14px", padding: "16px 20px", overflowX: "auto", height: "100%", alignItems: "flex-start" }}>
        {BOARD_COLUMNS.map(col => (
          <Column key={col.status} status={col.status} label={col.label} color={col.color}
            rows={rows.filter(r => boardColumnFor(r.task.status) === col.status)} />
        ))}
      </div>
      <DragOverlay>{active ? <CardBody row={active} dragging /> : null}</DragOverlay>
    </DndContext>
  );
}

function Column<T extends BoardRow>({ status, label, color, rows }: { status: BoardStatus; label: string; color: string; rows: T[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <div
      ref={setNodeRef}
      style={{
        width: "280px", flexShrink: 0, minHeight: "200px", maxHeight: "100%", display: "flex", flexDirection: "column",
        background: isOver ? "var(--accent-subtle, rgba(47,92,255,0.06))" : "var(--panel-hover, rgba(0,0,0,0.02))",
        border: `1px solid ${isOver ? "var(--accent)" : "var(--border)"}`, borderRadius: "10px",
        transition: "background 0.1s, border-color 0.1s",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "10px 12px" }}>
        <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: color }} />
        <span style={{ fontSize: "13px", fontWeight: 600, color: "var(--text-primary)" }}>{label}</span>
        <span style={{ fontSize: "11px", color: "var(--text-muted)", background: "var(--bg)", padding: "1px 7px", borderRadius: "10px", border: "1px solid var(--border)" }}>{rows.length}</span>
      </div>
      <div style={{ padding: "0 8px 8px", overflowY: "auto", flex: 1 }}>
        {rows.length === 0 && (
          <div style={{ fontSize: "12px", color: "var(--text-muted)", padding: "16px 6px", textAlign: "center", border: "1px dashed var(--border)", borderRadius: "8px" }}>
            Drop a task here
          </div>
        )}
        {rows.map(r => <Card key={r.task.id} row={r} />)}
      </div>
    </div>
  );
}

function Card({ row }: { row: BoardRow }) {
  const router = useRouter();
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: row.task.id });
  // A drop ends with a click on some browsers; don't treat it as "open".
  const draggedAt = useRef(0);
  if (isDragging) draggedAt.current = Date.now();
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      onClick={() => { if (Date.now() - draggedAt.current > 250) router.push(taskHref(row.task.projectId, row.task.id)); }}
      style={{ transform: CSS.Translate.toString(transform), opacity: isDragging ? 0.35 : 1, marginBottom: "6px", cursor: "grab" }}
    >
      <CardBody row={row} />
    </div>
  );
}

function CardBody({ row, dragging }: { row: BoardRow; dragging?: boolean }) {
  const done = row.task.status === "completed";
  const overdue = !done && dueBucket(row.task.dueDate) === "Overdue";
  return (
    <div style={{
      background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "8px", padding: "10px 12px",
      boxShadow: dragging ? "0 10px 28px rgba(0,0,0,0.16)" : "none", width: dragging ? "264px" : undefined,
    }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
        <PriorityDot priority={row.task.priority} />
        <Link
          href={taskHref(row.task.projectId, row.task.id)}
          draggable={false}
          onClick={(e) => e.stopPropagation()}
          style={{ flex: 1, fontSize: "13px", fontWeight: 500, color: "var(--text-primary)", textDecoration: done ? "line-through" : "none", lineHeight: 1.4 }}
        >
          {row.task.title}
        </Link>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "8px" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "11px", color: row.projectColor, maxWidth: "170px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: row.projectColor, flexShrink: 0 }} />
          {row.projectName}
        </span>
        {row.task.dueDate && (
          <span style={{ marginLeft: "auto", fontSize: "11px", color: overdue ? "#ef4444" : "var(--text-muted)" }}>
            {format(parseISO(row.task.dueDate), "MMM d")}
          </span>
        )}
      </div>
    </div>
  );
}
