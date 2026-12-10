"use client";
import { useState, useEffect, useRef, useCallback, use } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { ProjectListView } from "@/components/pm/project/ProjectListView";
import { KanbanBoard, KanbanBoardSkeleton } from "@/components/pm/board/KanbanBoard";
import { TaskDetailPanel } from "@/components/pm/task/TaskDetailPanel";
import { getPusherClient } from "@/lib/pusher/client";
import type { CompletedScope } from "@/lib/pm/completed-scope";
import { apiFetch, withBase } from "@/lib/base-path";
import { dateOnly } from "@/lib/pm/dates";

interface Project { id: string; name: string; color: string; status: string; description: string | null; orgId: string; defaultView?: string | null; isPublic?: boolean; }
interface Section { id: string; name: string; position: number; color?: string | null; }
interface Task {
  id: string; title: string; status: string; priority: string; dueDate: string | null;
  assigneeId: string | null; sectionId: string | null; position: number; labels: string[];
  completedAt: string | null; createdAt?: string; startDate?: string | null; parentTaskId?: string | null;
  assignees?: Array<{ id: string; name: string; email: string }>;
  subtaskCount?: number; commentCount?: number; attachmentCount?: number;
}

const PRIORITY_COLORS: Record<string, string> = {
  urgent: "#ef4444", high: "#f97316", medium: "#eab308", low: "#22c55e", none: "#6b7280",
};

const VIEWS = ["list", "board", "calendar", "timeline", "milestones"];

export default function ProjectPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = use(params);
  const searchParams = useSearchParams();
  const router = useRouter();
  const selectedTaskId = searchParams.get("task");
  const [project, setProject] = useState<Project | null>(null);
  // No ?view= → the project's own default view (Settings › General), not always List.
  const view = searchParams.get("view") ?? (VIEWS.includes(project?.defaultView ?? "") ? project!.defaultView! : "list");
  const [sections, setSections] = useState<Section[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);

  const handleTaskClick = (id: string) => {
    router.push(`?view=${view}&task=${id}`, { scroll: false });
  };
  const handleTaskClose = () => {
    router.push(`?view=${view}`, { scroll: false });
  };

  // Sequenced so a slow response to an earlier load can never overwrite a
  // newer one — edits in the task panel fire these in quick bursts.
  const tasksLoadSeq = useRef(0);
  /*
   * Open tasks and the last month's completed ones, unless someone asks for
   * the full history from the list. Loading everything made the orders board
   * a ~9 MB, 8,000-row page for one open task — see completed-scope.ts.
   */
  const [completedScope, setCompletedScope] = useState<CompletedScope>("recent");
  const loadTasks = useCallback(() => {
    const seq = ++tasksLoadSeq.current;
    apiFetch(`/api/pm/projects/${projectId}/tasks?completed=${completedScope}`).then(r => r.json()).then(d => {
      if (seq === tasksLoadSeq.current) setTasks(d.tasks ?? []);
    }).catch(() => {});
  }, [projectId, completedScope]);

  /*
   * `project` gates the whole page below, so a failure here used to strand it
   * on the loading skeleton for good: neither of these two calls had a .catch
   * (only loadTasks did), so one refused request left the board pulsing grey
   * with nothing clickable and no way back except a manual reload. The failure
   * is now recorded and offered as a retry.
   */
  const [loadFailed, setLoadFailed] = useState(false);
  const loadProject = useCallback(() => {
    setLoadFailed(false);
    apiFetch(`/api/pm/projects/${projectId}`)
      .then(r => r.json())
      .then(d => { d.project ? setProject(d.project) : setLoadFailed(true); })
      .catch(() => setLoadFailed(true));
    apiFetch(`/api/pm/projects/${projectId}/sections`)
      .then(r => r.json())
      .then(d => setSections(d.sections ?? []))
      .catch(() => {});
  }, [projectId]);

  // Separate, so loading the full history re-reads only the tasks.
  useEffect(() => { loadProject(); }, [loadProject]);
  useEffect(() => { loadTasks(); }, [loadTasks]);

  /*
   * Re-read the board when the tab comes back.
   *
   * Live updates arrive only over the Pusher socket, and a backgrounded tab is
   * throttled hard enough that the socket drops. pusher-js reconnects on
   * return, but Pusher does not replay what was missed and nothing here asked
   * for it — so every task created, moved or completed while someone was in
   * another tab was simply absent until they reloaded by hand.
   *
   * Rate-limited because these fire on every alt-tab, and flicking between two
   * tabs must not turn into a request per flick.
   */
  const lastLoadAt = useRef(Date.now());
  useEffect(() => {
    const resync = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastLoadAt.current < 10_000) return;
      lastLoadAt.current = Date.now();
      loadProject();
      loadTasks();
    };
    document.addEventListener("visibilitychange", resync);
    window.addEventListener("focus", resync);
    return () => {
      document.removeEventListener("visibilitychange", resync);
      window.removeEventListener("focus", resync);
    };
  }, [loadProject, loadTasks]);

  /*
   * Re-read ONE task's row and put it in place.
   *
   * This used to be loadTasks(): every assignee or due-date change re-fetched
   * the whole project, and the orders project holds 8,000+ tasks, so each
   * one-field edit cost a multi-megabyte download and a full re-render — the
   * "few seconds per update" people reported.
   *
   * A subtask has no row of its own on the board; its parent's counts are
   * what change, so that row is re-read instead. A task that comes back empty
   * was deleted or moved to another project, and leaves the list.
   */
  const refreshTask = useCallback((id: string) => {
    apiFetch(`/api/pm/projects/${projectId}/tasks?taskId=${encodeURIComponent(id)}`)
      .then(r => r.json())
      .then((d: { tasks?: Task[] }) => {
        const row = d.tasks?.[0];
        if (!row) {
          setTasks(prev => prev.filter(t => t.id !== id));
        } else if (row.parentTaskId) {
          refreshTask(row.parentTaskId);
        } else {
          setTasks(prev => prev.some(t => t.id === id)
            ? prev.map(t => t.id === id ? row : t)
            : [...prev, row]);
        }
      })
      .catch(() => {});
  }, [projectId]);

  // The task panel reports each write it makes; refresh that task's row behind
  // it so due dates, assignees and the rest show without a page refresh.
  // Debounced because one edit can be several writes (assignee add, then the
  // feed).
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleTaskChanged = useCallback(() => {
    if (!selectedTaskId) return;
    const id = selectedTaskId;
    if (reloadTimer.current) clearTimeout(reloadTimer.current);
    reloadTimer.current = setTimeout(() => refreshTask(id), 250);
  }, [selectedTaskId, refreshTask]);
  useEffect(() => () => { if (reloadTimer.current) clearTimeout(reloadTimer.current); }, []);

  // Pusher real-time subscriber
  useEffect(() => {
    if (!project?.orgId) return;
    // Shared with the task panel — see lib/pusher/client.ts.
    const client = getPusherClient();
    if (!client) return;

    // Must match projectChannel() in src/lib/pusher/server.ts — private-
    // prefixed so Pusher actually calls authEndpoint instead of treating this
    // as a public channel anyone with the app key could join.
    const channelName = `private-org-${project.orgId}-project-${projectId}`;
    const ch = client.subscribe(channelName);

    ch.bind("task.created", (data: { task: Task }) => {
      const task = data.task;
      setTasks(prev => prev.some(t => t.id === task.id) ? prev : [...prev, task]);
    });
    ch.bind("task.updated", (data: { task: Task }) => {
      const task = data.task;
      setTasks(prev => prev.map(t => t.id === task.id ? { ...t, ...task } : t));
    });
    ch.bind("task.deleted", (data: { id: string }) => {
      setTasks(prev => prev.filter(t => t.id !== data.id));
    });
    ch.bind("section.created", (data: { section: Section } | Section) => {
      const section = (data as { section: Section }).section ?? data as Section;
      setSections(prev => prev.some(s => s.id === section.id) ? prev : [...prev, section]);
    });

    return () => {
      ch.unbind_all();
      client.unsubscribe(channelName);
    };
  }, [project?.orgId, projectId]);

  const setView = (v: string) => {
    router.push(`?view=${v}`, { scroll: false });
  };

  if (!project && loadFailed) return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", height: "100%", gap: 12, padding: 24, textAlign: "center" }}>
      <p style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)" }}>This project could not be loaded.</p>
      <p style={{ fontSize: 13.5, color: "var(--text-muted)", maxWidth: 340 }}>
        The request did not come back. Nothing has been lost — it is usually a
        blip on the way to the server.
      </p>
      <button
        onClick={() => { loadProject(); loadTasks(); }}
        style={{ padding: "8px 16px", borderRadius: 6, border: "none", background: "var(--accent)", color: "#fff", fontSize: 13.5, cursor: "pointer" }}
      >
        Try again
      </button>
    </div>
  );

  if (!project) return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <div style={{ padding: "16px 24px 0", background: "var(--bg-elevated)", borderBottom: "1px solid var(--border)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px" }}>
          <div style={{ width: "12px", height: "12px", borderRadius: "50%", background: "var(--panel-hover)", animation: "skeleton-pulse 1.5s infinite" }} />
          <div style={{ width: "160px", height: "18px", borderRadius: "4px", background: "var(--panel-hover)", animation: "skeleton-pulse 1.5s infinite" }} />
        </div>
        <div style={{ display: "flex", gap: "4px" }}>
          {[...Array(5)].map((_, i) => <div key={i} style={{ width: "70px", height: "28px", borderRadius: "4px", background: "var(--panel-hover)", animation: "skeleton-pulse 1.5s infinite" }} />)}
        </div>
      </div>
      <KanbanBoardSkeleton />
    </div>
  );


  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      {/* Project header */}
      <div style={{ padding: "16px 24px 0", background: "var(--bg-elevated)", borderBottom: "1px solid var(--border)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px" }}>
          <span style={{ width: "12px", height: "12px", borderRadius: "50%", background: project.color, flexShrink: 0 }} />
          <h1 style={{ fontSize: "18px", fontWeight: 700, color: "var(--text-primary)" }}>{project.name}</h1>
          <a href={withBase(`/projects/${projectId}/stats`)} style={{ marginLeft: "auto", fontSize: "13px", color: "var(--text-muted)", textDecoration: "none", padding: "4px 10px", border: "1px solid var(--border)", borderRadius: "6px" }}>Stats</a>
          <a href={withBase(`/projects/${projectId}/settings`)} style={{ fontSize: "13px", color: "var(--text-muted)", textDecoration: "none", padding: "4px 10px", border: "1px solid var(--border)", borderRadius: "6px" }}>⚙ Settings</a>
        </div>
        <div style={{ display: "flex", gap: "4px" }}>
          {VIEWS.map(v => (
            <button key={v} onClick={() => setView(v)} style={{
              padding: "6px 14px", border: "none", background: "transparent", cursor: "pointer", fontSize: "13px",
              color: view === v ? "var(--accent)" : "var(--text-secondary)",
              borderBottom: view === v ? "2px solid var(--accent)" : "2px solid transparent",
              fontWeight: view === v ? 600 : 400,
              textTransform: "capitalize",
            }}>
              {v}
            </button>
          ))}
        </div>
      </div>

      {/* View content */}
      <div style={{ flex: 1, overflow: "hidden", position: "relative" }}>
        {view === "list" && (
          <ProjectListView
            projectId={projectId} project={project} sections={sections} tasks={tasks}
            setSections={setSections} setTasks={setTasks}
            onTaskClick={handleTaskClick}
            activeTaskId={selectedTaskId}
            completedScope={completedScope}
            onLoadAllCompleted={() => setCompletedScope("all")}
          />
        )}
        {view === "board" && (
          <KanbanBoard
            projectId={projectId} sections={sections} tasks={tasks}
            setSections={setSections} setTasks={setTasks}
            onTaskClick={handleTaskClick}
          />
        )}
        {view === "calendar" && <CalendarView tasks={tasks} onTaskClick={handleTaskClick} />}
        {view === "timeline" && <TimelineView tasks={tasks} sections={sections} onTaskClick={handleTaskClick} />}
        {view === "milestones" && <MilestonesView projectId={projectId} />}
      </div>

      {/* Task detail panel */}
      {selectedTaskId && (
        <TaskDetailPanel
          taskId={selectedTaskId}
          onClose={handleTaskClose}
          onChanged={handleTaskChanged}
        />
      )}
    </div>
  );
}

// ── Milestones View ───────────────────────────────────────────────────────────

interface Milestone {
  id: string; title: string; description: string | null;
  dueDate: string; status: string; reachedAt: string | null;
}

function MilestonesView({ projectId }: { projectId: string }) {
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDate, setNewDate] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDate, setEditDate] = useState("");
  const [editDesc, setEditDesc] = useState("");

  useEffect(() => {
    apiFetch(`/api/pm/projects/${projectId}/milestones`)
      .then(r => r.json())
      .then(d => { setMilestones(d.milestones ?? []); setLoading(false); });
  }, [projectId]);

  const createMilestone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newDate) return;
    setSaving(true);
    const res = await apiFetch(`/api/pm/projects/${projectId}/milestones`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: newTitle.trim(), dueDate: newDate, description: newDesc.trim() || null }),
    });
    const d = await res.json();
    if (d.milestone) {
      setMilestones(prev => [...prev, d.milestone]);
      setNewTitle(""); setNewDate(""); setNewDesc(""); setShowNew(false);
    }
    setSaving(false);
  };

  const toggleReached = async (ms: Milestone) => {
    const method = ms.status === "reached" ? "DELETE" : "POST";
    const res = await apiFetch(`/api/pm/milestones/${ms.id}/reach`, { method });
    const d = await res.json();
    if (d.milestone) setMilestones(prev => prev.map(m => m.id === ms.id ? d.milestone : m));
  };

  const startEdit = (ms: Milestone) => {
    setEditingId(ms.id);
    setEditTitle(ms.title);
    setEditDate(ms.dueDate.slice(0, 10));
    setEditDesc(ms.description ?? "");
  };

  const saveEdit = async (ms: Milestone) => {
    if (!editTitle.trim() || !editDate) return;
    const res = await apiFetch(`/api/pm/milestones/${ms.id}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: editTitle.trim(), dueDate: editDate, description: editDesc.trim() || null }),
    });
    const d = await res.json();
    if (d.milestone) setMilestones(prev => prev.map(m => m.id === ms.id ? d.milestone : m));
    setEditingId(null);
  };

  const deleteMilestone = async (id: string) => {
    if (!confirm("Delete this milestone?")) return;
    await apiFetch(`/api/pm/milestones/${id}`, { method: "DELETE" });
    setMilestones(prev => prev.filter(m => m.id !== id));
  };

  if (loading) return <div style={{ padding: "32px", color: "var(--text-muted)" }}>Loading…</div>;

  return (
    <div style={{ height: "100%", overflowY: "auto", padding: "24px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "20px" }}>
        <h2 style={{ fontSize: "16px", fontWeight: 700, color: "var(--text-primary)" }}>Milestones</h2>
        <button onClick={() => setShowNew(true)} style={{ padding: "7px 14px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "13px", cursor: "pointer" }}>
          + Add milestone
        </button>
      </div>

      {milestones.length === 0 && !showNew && (
        <div style={{ textAlign: "center", padding: "60px 0", color: "var(--text-muted)" }}>
          <div style={{ fontSize: "40px", marginBottom: "12px" }}>🏁</div>
          <div style={{ fontSize: "15px", fontWeight: 500, color: "var(--text-primary)" }}>No milestones yet</div>
          <div style={{ fontSize: "13px", marginTop: "4px" }}>Create milestones to track key dates and goals.</div>
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: "12px", maxWidth: "680px" }}>
        {milestones.map(ms => {
          const isReached = ms.status === "reached";
          const isOverdue = !isReached && dateOnly(ms.dueDate).getTime() + 86400000 <= Date.now();
          const isEditing = editingId === ms.id;
          return (
            <div key={ms.id} style={{
              background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "10px",
              opacity: isReached ? 0.75 : 1, overflow: "hidden",
            }}>
              {isEditing ? (
                <div style={{ padding: "16px", display: "flex", flexDirection: "column", gap: "10px" }}>
                  <input autoFocus value={editTitle} onChange={e => setEditTitle(e.target.value)}
                    style={{ padding: "7px 10px", border: "1px solid var(--accent)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none" }} />
                  <input type="date" value={editDate} onChange={e => setEditDate(e.target.value)}
                    style={{ padding: "7px 10px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none" }} />
                  <input value={editDesc} onChange={e => setEditDesc(e.target.value)} placeholder="Description (optional)"
                    style={{ padding: "7px 10px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none" }} />
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button onClick={() => setEditingId(null)} style={{ padding: "6px 12px", border: "1px solid var(--border)", borderRadius: "6px", background: "transparent", color: "var(--text-secondary)", fontSize: "13px", cursor: "pointer" }}>Cancel</button>
                    <button onClick={() => saveEdit(ms)} style={{ padding: "6px 12px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "13px", cursor: "pointer" }}>Save</button>
                  </div>
                </div>
              ) : (
                <div style={{ display: "flex", alignItems: "flex-start", gap: "14px", padding: "16px" }}>
                  <button
                    onClick={() => toggleReached(ms)}
                    title={isReached ? "Click to unmark" : "Mark as reached"}
                    style={{
                      width: "28px", height: "28px", borderRadius: "50%", flexShrink: 0,
                      border: `2px solid ${isReached ? "var(--positive)" : isOverdue ? "var(--negative)" : "var(--border)"}`,
                      background: isReached ? "var(--positive)" : "transparent",
                      cursor: "pointer",
                      display: "flex", alignItems: "center", justifyContent: "center",
                      fontSize: "14px", color: "white",
                    }}
                  >
                    {isReached ? "✓" : ""}
                  </button>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: "14px", fontWeight: 600, color: "var(--text-primary)", textDecoration: isReached ? "line-through" : "none" }}>{ms.title}</div>
                    {ms.description && <div style={{ fontSize: "13px", color: "var(--text-muted)", marginTop: "3px" }}>{ms.description}</div>}
                    <div style={{ marginTop: "6px", display: "flex", gap: "10px", alignItems: "center" }}>
                      <span style={{ fontSize: "12px", color: isReached ? "var(--positive)" : isOverdue ? "var(--negative)" : "var(--text-muted)" }}>
                        {isOverdue ? "Overdue" : "Due"} {dateOnly(ms.dueDate).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                      </span>
                      {ms.reachedAt && <span style={{ fontSize: "12px", color: "var(--positive)" }}>· reached {new Date(ms.reachedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "4px", flexShrink: 0 }}>
                    <button onClick={() => startEdit(ms)} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: "13px", padding: "2px 6px" }} title="Edit">✏️</button>
                    <button onClick={() => deleteMilestone(ms.id)} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: "16px", padding: "2px 4px" }}>×</button>
                  </div>
                </div>
              )}
            </div>
          );
        })}

        {showNew && (
          <form onSubmit={createMilestone} style={{ padding: "16px", background: "var(--bg-elevated)", border: "1px solid var(--accent)", borderRadius: "10px" }}>
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <input
                autoFocus value={newTitle} onChange={e => setNewTitle(e.target.value)}
                placeholder="Milestone title"
                style={{ padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none" }}
              />
              <input
                type="date" value={newDate} onChange={e => setNewDate(e.target.value)}
                required
                style={{ padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none" }}
              />
              <input
                value={newDesc} onChange={e => setNewDesc(e.target.value)}
                placeholder="Description (optional)"
                style={{ padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none" }}
              />
              <div style={{ display: "flex", gap: "8px" }}>
                <button type="button" onClick={() => { setShowNew(false); setNewTitle(""); setNewDate(""); setNewDesc(""); }} style={{ padding: "7px 14px", border: "1px solid var(--border)", borderRadius: "6px", background: "transparent", color: "var(--text-secondary)", fontSize: "13px", cursor: "pointer" }}>Cancel</button>
                <button type="submit" disabled={saving || !newTitle.trim() || !newDate} style={{ padding: "7px 14px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "13px", cursor: "pointer", opacity: (saving || !newTitle.trim() || !newDate) ? 0.6 : 1 }}>
                  {saving ? "Saving…" : "Add milestone"}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

// ── Calendar View ─────────────────────────────────────────────────────────────

function CalendarView({ tasks, onTaskClick }: { tasks: Task[]; onTaskClick: (id: string) => void }) {
  const [currentDate, setCurrentDate] = useState(() => new Date());

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();

  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  const startDow = firstDay.getDay(); // 0=Sun

  // Build day grid
  const gridStart = new Date(firstDay);
  gridStart.setDate(gridStart.getDate() - startDow);
  const totalCells = Math.ceil((startDow + lastDay.getDate()) / 7) * 7;
  const days: Date[] = [];
  for (let i = 0; i < totalCells; i++) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    days.push(d);
  }

  const todayStr = new Date().toISOString().slice(0, 10);

  // Index tasks by due date
  const tasksByDate = tasks.reduce<Record<string, Task[]>>((acc, t) => {
    if (t.dueDate) {
      if (!acc[t.dueDate]) acc[t.dueDate] = [];
      acc[t.dueDate].push(t);
    }
    return acc;
  }, {});
  const noDateTasks = tasks.filter(t => !t.dueDate);

  const DOW_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const monthLabel = currentDate.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  const goBack = () => {
    const d = new Date(currentDate);
    d.setMonth(d.getMonth() - 1);
    setCurrentDate(d);
  };
  const goForward = () => {
    const d = new Date(currentDate);
    d.setMonth(d.getMonth() + 1);
    setCurrentDate(d);
  };

  const weeks: Date[][] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));

  const fmtDate = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      {/* Navigation header */}
      <div style={{ padding: "12px 20px", display: "flex", alignItems: "center", gap: "10px", flexShrink: 0, borderBottom: "1px solid var(--border)", background: "var(--bg)" }}>
        <button onClick={goBack} style={{ padding: "4px 10px", border: "1px solid var(--border)", borderRadius: "4px", background: "var(--bg)", cursor: "pointer", color: "var(--text-primary)", fontSize: "14px" }}>‹</button>
        <span style={{ fontSize: "15px", fontWeight: 600, color: "var(--text-primary)", minWidth: "180px", textAlign: "center" }}>{monthLabel}</span>
        <button onClick={goForward} style={{ padding: "4px 10px", border: "1px solid var(--border)", borderRadius: "4px", background: "var(--bg)", cursor: "pointer", color: "var(--text-primary)", fontSize: "14px" }}>›</button>
        <button onClick={() => setCurrentDate(new Date())} style={{ marginLeft: "4px", padding: "4px 12px", border: "1px solid var(--border)", borderRadius: "4px", background: "var(--bg)", cursor: "pointer", fontSize: "12px", color: "var(--text-muted)" }}>Today</button>
      </div>

      <div style={{ flex: 1, overflow: "auto" }}>
        {/* Day-of-week headers */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", borderBottom: "1px solid var(--border)", background: "var(--bg-elevated)" }}>
          {DOW_LABELS.map(d => (
            <div key={d} style={{ padding: "8px", textAlign: "center", fontSize: "11px", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.05em" }}>{d}</div>
          ))}
        </div>

        {/* Weeks grid */}
        {weeks.map((week, wi) => (
          <div key={wi} style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", borderBottom: "1px solid var(--border)" }}>
            {week.map((day, di) => {
              const dateStr = fmtDate(day);
              const isToday = dateStr === todayStr;
              const isCurrentMonth = day.getMonth() === month;
              const dayTasks = tasksByDate[dateStr] ?? [];

              return (
                <div
                  key={di}
                  style={{
                    minHeight: "100px", padding: "6px 8px",
                    borderRight: di < 6 ? "1px solid var(--border)" : "none",
                    background: isToday ? "var(--accent-subtle)" : "var(--bg)",
                    opacity: isCurrentMonth ? 1 : 0.4,
                  }}
                >
                  <div style={{
                    fontSize: "12px", fontWeight: isToday ? 700 : 400,
                    color: isToday ? "var(--accent)" : "var(--text-muted)",
                    marginBottom: "4px", display: "flex", alignItems: "center", justifyContent: "flex-end",
                  }}>
                    {isToday ? (
                      <span style={{ width: "20px", height: "20px", borderRadius: "50%", background: "var(--accent)", color: "white", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "11px" }}>
                        {day.getDate()}
                      </span>
                    ) : day.getDate()}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                    {dayTasks.slice(0, 3).map(t => (
                      <button
                        key={t.id}
                        onClick={() => onTaskClick(t.id)}
                        style={{
                          padding: "2px 5px", borderRadius: "3px", border: "none", cursor: "pointer",
                          textAlign: "left",
                          background: (PRIORITY_COLORS[t.priority] ?? PRIORITY_COLORS.none) + "25",
                          borderLeft: `3px solid ${PRIORITY_COLORS[t.priority] ?? PRIORITY_COLORS.none}`,
                          fontSize: "11px", color: "var(--text-primary)",
                          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", width: "100%",
                        }}
                        title={t.title}
                      >
                        {t.title}
                      </button>
                    ))}
                    {dayTasks.length > 3 && (
                      <div style={{ fontSize: "10px", color: "var(--text-muted)", padding: "0 2px" }}>
                        +{dayTasks.length - 3} more
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ))}

        {/* No-date strip */}
        {noDateTasks.length > 0 && (
          <div style={{ padding: "12px 16px", borderTop: "1px solid var(--border)", background: "var(--bg-elevated)" }}>
            <div style={{ fontSize: "11px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "8px", textTransform: "uppercase" }}>
              No date — {noDateTasks.length} task{noDateTasks.length !== 1 ? "s" : ""}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
              {noDateTasks.map(t => (
                <button
                  key={t.id}
                  onClick={() => onTaskClick(t.id)}
                  style={{
                    padding: "3px 8px", borderRadius: "4px", border: "none", cursor: "pointer",
                    background: (PRIORITY_COLORS[t.priority] ?? PRIORITY_COLORS.none) + "25",
                    borderLeft: `3px solid ${PRIORITY_COLORS[t.priority] ?? PRIORITY_COLORS.none}`,
                    fontSize: "12px", color: "var(--text-primary)",
                  }}
                >
                  {t.title}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Timeline / Gantt View ─────────────────────────────────────────────────────

const MS_DAY = 24 * 60 * 60 * 1000;
/** A date-only string ("2026-12-14") as local midnight, so bars don't shift a day west of UTC. */
function dayMs(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : new Date(s).getTime();
}

function TimelineView({ tasks, sections, onTaskClick }: { tasks: Task[]; sections: Section[]; onTaskClick: (id: string) => void }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const tasksWithDates = tasks.filter(t => t.dueDate);

  const DAY_WIDTH = 28;
  const ROW_HEIGHT = 40;
  const LEFT_COL = 240;
  const HEADER_H = 36;

  // A bar runs from the start date (or, without one, the creation date, but never more than two weeks
  // before the due date) to the end of the due day.
  const span = (t: Task) => {
    const end = t.dueDate ? dayMs(t.dueDate) + MS_DAY : Date.now();
    let start = t.startDate ? dayMs(t.startDate) : t.createdAt ? new Date(t.createdAt).getTime() : end - MS_DAY;
    if (!t.startDate) start = Math.max(start, end - 14 * MS_DAY);
    if (start >= end) start = end - MS_DAY;
    return { start, end };
  };

  const spans = tasksWithDates.map(span);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const minDate = Math.min(today.getTime(), ...spans.map(s => s.start));
  const maxDate = Math.max(today.getTime() + MS_DAY, ...spans.map(s => s.end));
  const rangeStart = new Date(minDate - 7 * MS_DAY); rangeStart.setHours(0, 0, 0, 0);
  // Weeks start on Monday.
  rangeStart.setDate(rangeStart.getDate() - ((rangeStart.getDay() + 6) % 7));
  const rangeEnd = maxDate + 21 * MS_DAY;
  const totalDays = Math.ceil((rangeEnd - rangeStart.getTime()) / MS_DAY);
  const totalWidth = Math.max(totalDays * DAY_WIDTH, 400);
  const x = (ms: number) => ((ms - rangeStart.getTime()) / MS_DAY) * DAY_WIDTH;
  const todayLeft = x(Date.now());

  const scrollToToday = useCallback((smooth = true) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ left: Math.max(0, todayLeft - 7 * DAY_WIDTH), behavior: smooth ? "smooth" : "auto" });
  }, [todayLeft]);
  useEffect(() => { scrollToToday(false); }, [scrollToToday]);

  if (tasksWithDates.length === 0) {
    return (
      <div style={{ padding: "60px 32px", textAlign: "center" }}>
        <div style={{ fontSize: "40px", marginBottom: "12px" }}>📅</div>
        <div style={{ fontSize: "16px", fontWeight: 500, color: "var(--text-primary)" }}>No timeline data</div>
        <div style={{ fontSize: "13px", color: "var(--text-muted)", marginTop: "4px" }}>
          Add due dates to tasks to see them on the timeline.
        </div>
      </div>
    );
  }

  const weekLabels: { label: string; left: number }[] = [];
  for (let c = new Date(rangeStart); c.getTime() <= rangeEnd; c.setDate(c.getDate() + 7))
    weekLabels.push({ label: c.toLocaleDateString("en-US", { month: "short", day: "numeric" }), left: x(c.getTime()) });

  type RowItem = { kind: "section"; name: string } | { kind: "task"; task: Task };
  const rows: RowItem[] = [];
  const added = new Set<string>();
  for (const sec of sections) {
    const secTasks = tasks.filter(t => t.sectionId === sec.id && !t.parentTaskId);
    if (secTasks.length === 0) continue;
    rows.push({ kind: "section", name: sec.name });
    for (const t of secTasks) { rows.push({ kind: "task", task: t }); added.add(t.id); }
  }
  const ungrouped = tasks.filter(t => !added.has(t.id) && !t.parentTaskId);
  if (ungrouped.length > 0) {
    if (sections.length > 0) rows.push({ kind: "section", name: "No section" });
    for (const t of ungrouped) rows.push({ kind: "task", task: t });
  }

  const sticky = { position: "sticky" as const, left: 0, zIndex: 3 };
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ display: "flex", justifyContent: "flex-end", padding: "6px 12px", borderBottom: "1px solid var(--border)" }}>
        <button onClick={() => scrollToToday()} style={{ fontSize: "12px", padding: "4px 10px", border: "1px solid var(--border)", borderRadius: "6px", background: "var(--bg-elevated)", color: "var(--text-primary)", cursor: "pointer" }}>Today</button>
      </div>
      {/* One scroll container: names stay pinned on the left, dates on top, and rows can't drift apart. */}
      <div ref={scrollRef} style={{ flex: 1, overflow: "auto", position: "relative" }}>
        <div style={{ width: `${LEFT_COL + totalWidth}px`, position: "relative" }}>
          <div style={{ display: "flex", height: `${HEADER_H}px`, position: "sticky", top: 0, zIndex: 4, background: "var(--bg-elevated)", borderBottom: "1px solid var(--border)" }}>
            <div style={{ ...sticky, zIndex: 5, width: `${LEFT_COL}px`, flexShrink: 0, background: "var(--bg-elevated)", borderRight: "1px solid var(--border)", display: "flex", alignItems: "center", padding: "0 14px" }}>
              <span style={{ fontSize: "11px", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase" }}>Task</span>
            </div>
            <div style={{ position: "relative", width: `${totalWidth}px` }}>
              {weekLabels.map((wl, i) => (
                <div key={i} style={{ position: "absolute", left: `${wl.left}px`, top: 0, height: "100%", display: "flex", alignItems: "center", padding: "0 8px", borderLeft: "1px solid var(--border)" }}>
                  <span style={{ fontSize: "11px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>{wl.label}</span>
                </div>
              ))}
              <div title="Today" style={{ position: "absolute", left: `${todayLeft}px`, top: 0, bottom: 0, width: "2px", background: "var(--accent)" }} />
            </div>
          </div>
          {rows.map((row, i) => (
            <div key={i} style={{ display: "flex", height: `${ROW_HEIGHT}px`, borderBottom: "1px solid var(--border)", background: row.kind === "section" ? "var(--bg-elevated)" : undefined }}>
              <div
                style={{ ...sticky, width: `${LEFT_COL}px`, flexShrink: 0, padding: "0 14px", display: "flex", alignItems: "center", borderRight: "1px solid var(--border)", background: row.kind === "section" ? "var(--bg-elevated)" : "var(--bg)", cursor: row.kind === "task" ? "pointer" : undefined }}
                onClick={row.kind === "task" ? () => onTaskClick(row.task.id) : undefined}
              >
                {row.kind === "section" ? (
                  <span style={{ fontSize: "11px", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase" }}>{row.name}</span>
                ) : (
                  <span style={{ fontSize: "13px", color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textDecoration: row.task.completedAt ? "line-through" : undefined, opacity: row.task.completedAt ? 0.6 : 1 }}>{row.task.title}</span>
                )}
              </div>
              <div style={{ position: "relative", width: `${totalWidth}px` }}>
                <div style={{ position: "absolute", left: `${todayLeft}px`, top: 0, bottom: 0, width: "2px", background: "var(--accent)", opacity: 0.25 }} />
                {row.kind === "task" && row.task.dueDate && (() => {
                  const s = span(row.task);
                  const left = x(s.start), width = Math.max(DAY_WIDTH, x(s.end) - left);
                  const color = PRIORITY_COLORS[row.task.priority] ?? PRIORITY_COLORS.none;
                  const done = !!row.task.completedAt;
                  return (
                    <button
                      onClick={() => onTaskClick(row.task.id)}
                      title={`${row.task.title}${row.task.startDate ? ` · ${row.task.startDate} → ` : " · due "}${row.task.dueDate}`}
                      style={{ position: "absolute", left: `${left}px`, width: `${width}px`, top: "8px", height: `${ROW_HEIGHT - 16}px`, background: color + (done ? "18" : "35"), border: `1.5px solid ${color}`, borderRadius: "4px", cursor: "pointer", padding: "0 6px", overflow: "hidden", textAlign: "left", fontSize: "11px", color: "var(--text-primary)", whiteSpace: "nowrap", textOverflow: "ellipsis", zIndex: 2, opacity: done ? 0.55 : 1 }}
                    >
                      {width > 50 ? row.task.title : ""}
                    </button>
                  );
                })()}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
