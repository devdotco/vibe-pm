"use client";
import { useState, useEffect, use } from "react";
import { useRouter } from "next/navigation";
import { apiFetch, withBase } from "@/lib/base-path";

interface Project {
  id: string; name: string; description: string | null; color: string; status: string;
  icon: string | null; defaultView: string; isPublic: boolean;
  startDate: string | null; dueDate: string | null;
}
interface ProjectSettings { messagingChannelId: string | null; notifyOn: string[]; }
interface Member { id: string; projectId: string; userId: string; role: string; joinedAt: string; userName: string | null; userEmail: string | null; userAvatarUrl: string | null; }
interface OrgUser { id: string; name: string; email: string; status: string; }
interface Automation {
  id: string; name: string; triggerType: string; actionType: string; isEnabled: boolean; lastRunAt: string | null; runCount: number;
  triggerConditions?: { value?: string } | null; actionParams?: Record<string, unknown> | null;
}
interface SectionOpt { id: string; name: string; }

const NOTIFY_OPTIONS = [
  { key: "task.created", label: "Task created" },
  { key: "task.completed", label: "Task completed" },
  { key: "task.overdue", label: "Task overdue" },
  { key: "task.assigned", label: "Task assigned" },
  { key: "milestone.reached", label: "Milestone reached" },
];

export default function ProjectSettingsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = use(params);
  const [tab, setTab] = useState("general");
  const [project, setProject] = useState<Project | null>(null);
  const [settings, setSettings] = useState<ProjectSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  useEffect(() => {
    apiFetch(`/api/pm/projects/${projectId}`).then(r => r.json()).then(d => setProject(d.project));
    apiFetch(`/api/pm/projects/${projectId}/settings`).then(r => r.json()).then(d => setSettings(d.settings));
  }, [projectId]);

  const saveProject = async (patch: Partial<Project>) => {
    setSaving(true);
    setSaveError("");
    const res = await apiFetch(`/api/pm/projects/${projectId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    const d = await res.json().catch(() => ({}));
    if (d.project) setProject(d.project);
    if (!res.ok) setSaveError(d.error ?? "Could not save");
    setSaving(false);
  };

  const saveSettings = async (patch: Partial<ProjectSettings>) => {
    const newSettings = { ...settings, ...patch };
    setSettings(newSettings as ProjectSettings);
    setSaveError("");
    const res = await apiFetch(`/api/pm/projects/${projectId}/settings`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setSaveError(d.error ?? "Could not save");
    }
  };

  const TABS = ["general", "members", "messaging", "integrations", "automations", "import"];

  if (!project) return <div style={{ padding: "32px", color: "var(--text-muted)" }}>Loading...</div>;

  return (
    <div style={{ maxWidth: "700px", margin: "0 auto", padding: "32px 24px" }}>
      <h2 style={{ fontSize: "18px", fontWeight: 700, color: "var(--text-primary)", marginBottom: "24px" }}>Project Settings</h2>
      {saveError && (
        <div role="alert" style={{ marginBottom: "16px", padding: "10px 14px", background: "#fef2f2", border: "1px solid #fecaca", borderRadius: "8px", fontSize: "13px", color: "#dc2626" }}>{saveError}</div>
      )}
      <div style={{ display: "flex", gap: "4px", marginBottom: "28px", borderBottom: "1px solid var(--border)", paddingBottom: "0" }}>
        {TABS.map(t => (
          <button key={t} onClick={() => setTab(t)} style={{
            padding: "8px 16px", border: "none", background: "none", cursor: "pointer", fontSize: "14px",
            color: tab === t ? "var(--accent)" : "var(--text-secondary)",
            borderBottom: tab === t ? "2px solid var(--accent)" : "2px solid transparent",
            fontWeight: tab === t ? 600 : 400, textTransform: "capitalize",
          }}>
            {t}
          </button>
        ))}
      </div>

      {tab === "general" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <label>
            <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px", textTransform: "uppercase" }}>Project name</div>
            <input value={project.name} onChange={e => setProject(p => p ? { ...p, name: e.target.value } : p)}
              onBlur={e => saveProject({ name: e.target.value })}
              style={{ width: "100%", padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none" }} />
          </label>
          <label>
            <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px", textTransform: "uppercase" }}>Description</div>
            <textarea value={project.description ?? ""} onChange={e => setProject(p => p ? { ...p, description: e.target.value } : p)}
              onBlur={e => saveProject({ description: e.target.value })} rows={3}
              style={{ width: "100%", padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none", resize: "vertical", fontFamily: "inherit" }} />
          </label>
          <label>
            <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px", textTransform: "uppercase" }}>Status</div>
            <select value={project.status} onChange={e => saveProject({ status: e.target.value })}
              style={{ padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", cursor: "pointer" }}>
              <option value="active">Active</option>
              <option value="on_hold">On Hold</option>
              <option value="completed">Completed</option>
              <option value="archived">Archived</option>
            </select>
          </label>
          {/* Icon (emoji) */}
          <label>
            <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px", textTransform: "uppercase" }}>Icon (emoji)</div>
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <span style={{ fontSize: "28px", lineHeight: 1 }}>{project.icon ?? "📋"}</span>
              <input
                value={project.icon ?? ""}
                onChange={e => setProject(p => p ? { ...p, icon: e.target.value } : p)}
                onBlur={e => saveProject({ icon: e.target.value || null })}
                placeholder="e.g. 🚀"
                maxLength={4}
                style={{ width: "80px", padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "18px", background: "var(--bg)", color: "var(--text-primary)", outline: "none", textAlign: "center" }}
              />
            </div>
          </label>

          {/* Default view */}
          <label>
            <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px", textTransform: "uppercase" }}>Default view</div>
            <select
              value={project.defaultView}
              onChange={e => { setProject(p => p ? { ...p, defaultView: e.target.value } : p); saveProject({ defaultView: e.target.value }); }}
              style={{ padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", cursor: "pointer" }}
            >
              <option value="list">List</option>
              <option value="board">Board</option>
              <option value="calendar">Calendar</option>
              <option value="timeline">Timeline</option>
              <option value="milestones">Milestones</option>
            </select>
          </label>

          {/* Dates */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <label>
              <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px", textTransform: "uppercase" }}>Start date</div>
              <input
                type="date"
                value={project.startDate ?? ""}
                onChange={e => setProject(p => p ? { ...p, startDate: e.target.value || null } : p)}
                onBlur={e => saveProject({ startDate: e.target.value || null })}
                style={{ width: "100%", padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none" }}
              />
            </label>
            <label>
              <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px", textTransform: "uppercase" }}>Due date</div>
              <input
                type="date"
                value={project.dueDate ?? ""}
                onChange={e => setProject(p => p ? { ...p, dueDate: e.target.value || null } : p)}
                onBlur={e => saveProject({ dueDate: e.target.value || null })}
                style={{ width: "100%", padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none" }}
              />
            </label>
          </div>

          {/* Visibility */}
          <div>
            <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "8px", textTransform: "uppercase" }}>Visibility</div>
            <label style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={project.isPublic}
                onChange={e => { setProject(p => p ? { ...p, isPublic: e.target.checked } : p); saveProject({ isPublic: e.target.checked }); }}
                style={{ width: "15px", height: "15px", accentColor: "var(--accent)", cursor: "pointer" }}
              />
              <div>
                <div style={{ fontSize: "14px", color: "var(--text-primary)" }}>Public project</div>
                <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>All workspace members can view this project</div>
              </div>
            </label>
          </div>

          {saving && <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>Saving...</div>}

          {/* Danger zone */}
          <div style={{ marginTop: "24px", padding: "16px", border: "1px solid #ef444440", borderRadius: "8px", background: "#ef444408" }}>
            <div style={{ fontSize: "13px", fontWeight: 600, color: "#ef4444", marginBottom: "12px" }}>Danger Zone</div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
              <div>
                <div style={{ fontSize: "13px", color: "var(--text-primary)", fontWeight: 500 }}>Archive this project</div>
                <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>Hides the project from your project list. Its tasks and history are kept, and you can restore it any time from the Archived tab on Projects.</div>
              </div>
              <ArchiveProjectButton projectId={projectId} projectName={project.name} />
            </div>
          </div>
        </div>
      )}

      {tab === "messaging" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          <div>
            <div style={{ fontSize: "14px", fontWeight: 600, color: "var(--text-primary)", marginBottom: "8px" }}>Link messaging channel</div>
            <div style={{ fontSize: "13px", color: "var(--text-muted)", marginBottom: "12px" }}>
              Paste the channel ID from the messaging module to link this project.
              Task events will be posted to that channel.
            </div>
            <input
              value={settings?.messagingChannelId ?? ""}
              onChange={e => setSettings(s => s ? { ...s, messagingChannelId: e.target.value } : s)}
              onBlur={e => saveSettings({ messagingChannelId: e.target.value || null })}
              placeholder="Channel ID"
              style={{ width: "100%", padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none" }}
            />
          </div>
          <div>
            <div style={{ fontSize: "14px", fontWeight: 600, color: "var(--text-primary)", marginBottom: "12px" }}>Notifications</div>
            <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
              {NOTIFY_OPTIONS.map(opt => {
                const checked = settings?.notifyOn?.includes(opt.key) ?? true;
                return (
                  <label key={opt.key} style={{ display: "flex", alignItems: "center", gap: "10px", cursor: "pointer" }}>
                    <input type="checkbox" checked={checked}
                      onChange={e => {
                        const current = settings?.notifyOn ?? [];
                        const newOn = e.target.checked ? [...current, opt.key] : current.filter(k => k !== opt.key);
                        saveSettings({ notifyOn: newOn });
                      }}
                      style={{ width: "15px", height: "15px", accentColor: "var(--accent)", cursor: "pointer" }} />
                    <div>
                      <div style={{ fontSize: "14px", color: "var(--text-primary)" }}>{opt.label}</div>
                      {settings?.messagingChannelId && (
                        <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                          &rarr; {checked ? "Will post to" : "Won't post to"} #{settings.messagingChannelId}
                        </div>
                      )}
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {tab === "integrations" && (
        <IntegrationsTab projectId={projectId} />
      )}

      {tab === "automations" && (
        <div>
          <AutomationsTab projectId={projectId} />
        </div>
      )}

      {tab === "members" && (
        <MembersTab projectId={projectId} />
      )}

      {tab === "import" && (
        <ImportTab projectId={projectId} />
      )}
    </div>
  );
}

// ── Archive Project Button ────────────────────────────────────────────────────
//
// This said "Delete … permanently … cannot be undone" while the API has only
// ever archived. It now says what it does, and Projects › Archived restores.

function ArchiveProjectButton({ projectId, projectName }: { projectId: string; projectName: string }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [error, setError] = useState("");

  if (!confirm) {
    return (
      <button
        onClick={() => setConfirm(true)}
        style={{ padding: "7px 14px", background: "#ef4444", color: "white", border: "none", borderRadius: "6px", fontSize: "13px", fontWeight: 500, cursor: "pointer", flexShrink: 0 }}
      >
        Archive project
      </button>
    );
  }

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 }} onClick={() => setConfirm(false)}>
      <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "12px", padding: "24px", width: "380px", boxShadow: "0 20px 60px rgba(0,0,0,0.2)" }} onClick={e => e.stopPropagation()}>
        <h3 style={{ fontSize: "16px", fontWeight: 700, marginBottom: "8px", color: "var(--text-primary)" }}>Archive project?</h3>
        <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginBottom: "16px" }}>
          <strong>{projectName}</strong> will be hidden from your project list. Nothing is deleted — restore it from the Archived tab on Projects.
        </p>
        {error && <div style={{ fontSize: "12px", color: "#dc2626", marginBottom: "12px" }}>{error}</div>}
        <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
          <button type="button" onClick={() => setConfirm(false)} style={{ padding: "7px 14px", border: "1px solid var(--border)", borderRadius: "6px", background: "transparent", color: "var(--text-secondary)", fontSize: "13px", cursor: "pointer" }}>Cancel</button>
          <button
            disabled={archiving}
            onClick={async () => {
              setArchiving(true); setError("");
              const res = await apiFetch(`/api/pm/projects/${projectId}`, { method: "DELETE" });
              if (!res.ok) {
                const d = await res.json().catch(() => ({}));
                setError(d.error ?? "Could not archive the project");
                setArchiving(false);
                return;
              }
              router.push("/projects?filter=archived");
            }}
            style={{ padding: "7px 14px", background: "#ef4444", color: "white", border: "none", borderRadius: "6px", fontSize: "13px", fontWeight: 500, cursor: "pointer", opacity: archiving ? 0.5 : 1 }}
          >
            {archiving ? "Archiving…" : "Archive project"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Members Tab ───────────────────────────────────────────────────────────────

function MembersTab({ projectId }: { projectId: string }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [allUsers, setAllUsers] = useState<OrgUser[]>([]);
  const [addUserId, setAddUserId] = useState("");
  const [addRole, setAddRole] = useState("editor");
  const [adding, setAdding] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    Promise.all([
      apiFetch(`/api/pm/projects/${projectId}/members`).then(r => r.json()),
      apiFetch(`/api/pm/admin/users`).then(r => r.json()),
    ]).then(([membersData, usersData]) => {
      setMembers(membersData.members ?? []);
      setAllUsers(usersData.users ?? []);
      setLoading(false);
    });
  }, [projectId]);

  const memberIds = new Set(members.map(m => m.userId));
  const availableUsers = allUsers.filter(u => !memberIds.has(u.id) && u.status === "active");

  const addMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addUserId) return;
    setAdding(true);
    const res = await apiFetch(`/api/pm/projects/${projectId}/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: addUserId, role: addRole }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) setError(d.error ?? "Could not add the member");
    if (d.member) {
      setError("");
      const addedUser = allUsers.find(u => u.id === addUserId);
      setMembers(prev => [...prev, {
        ...d.member,
        joinedAt: typeof d.member.joinedAt === "string" ? d.member.joinedAt : new Date(d.member.joinedAt).toISOString(),
        userName: addedUser?.name ?? null,
        userEmail: addedUser?.email ?? null,
        userAvatarUrl: null,
      }]);
      setAddUserId("");
      setAddRole("editor");
    }
    setAdding(false);
  };

  const removeMember = async (userId: string) => {
    const res = await apiFetch(`/api/pm/projects/${projectId}/members/${userId}`, { method: "DELETE" });
    if (!res.ok) { const d = await res.json().catch(() => ({})); setError(d.error ?? "Could not remove the member"); return; }
    setError("");
    setMembers(prev => prev.filter(m => m.userId !== userId));
  };

  const changeRole = async (userId: string, role: string) => {
    const res = await apiFetch(`/api/pm/projects/${projectId}/members/${userId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setError(d.error ?? "Could not change the role"); return; }
    setError("");
    setMembers(prev => prev.map(m => m.userId === userId ? { ...m, role } : m));
  };

  if (loading) return <div style={{ color: "var(--text-muted)", fontSize: "14px" }}>Loading members...</div>;

  return (
    <div>
      <div style={{ fontSize: "14px", fontWeight: 600, color: "var(--text-primary)", marginBottom: "16px" }}>
        Project members ({members.length})
      </div>
      <div style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "12px" }}>
        Viewers can see tasks but not change them. Editors change tasks. Owners and admins also manage settings and members. Workspace admins always have full access.
      </div>
      {error && <div role="alert" style={{ marginBottom: "12px", fontSize: "13px", color: "#dc2626" }}>{error}</div>}

      {/* Member list */}
      <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "24px" }}>
        {members.length === 0 && (
          <div style={{ color: "var(--text-muted)", fontSize: "14px", textAlign: "center", padding: "24px 0" }}>No members yet</div>
        )}
        {members.map(m => (
          <div key={m.id} style={{ display: "flex", alignItems: "center", gap: "12px", padding: "12px 14px", background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "8px" }}>
            <div style={{ width: "34px", height: "34px", borderRadius: "50%", background: "var(--accent-subtle)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "13px", fontWeight: 600, color: "var(--accent)", flexShrink: 0 }}>
              {(m.userName ?? m.userEmail ?? "?").charAt(0).toUpperCase()}
            </div>
            <div style={{ flex: 1, overflow: "hidden" }}>
              <div style={{ fontSize: "14px", fontWeight: 500, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {m.userName ?? m.userEmail ?? m.userId.slice(0, 8)}
              </div>
              {m.userEmail && (
                <div style={{ fontSize: "12px", color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.userEmail}</div>
              )}
            </div>
            <select
              value={m.role}
              onChange={e => changeRole(m.userId, e.target.value)}
              title="Role"
              style={{ fontSize: "12px", color: "var(--text-secondary)", padding: "2px 6px", border: "1px solid var(--border)", borderRadius: "4px", background: "var(--bg)", cursor: "pointer", flexShrink: 0 }}
            >
              <option value="viewer">Viewer</option>
              <option value="editor">Editor</option>
              <option value="admin">Admin</option>
              <option value="owner">Owner</option>
            </select>
            <button
              onClick={() => removeMember(m.userId)}
              title="Remove member"
              style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: "16px", padding: "2px 4px", flexShrink: 0 }}
            >
              ×
            </button>
          </div>
        ))}
      </div>

      {/* Add member form */}
      {availableUsers.length > 0 && (
        <div style={{ borderTop: "1px solid var(--border)", paddingTop: "20px" }}>
          <div style={{ fontSize: "14px", fontWeight: 600, color: "var(--text-primary)", marginBottom: "12px" }}>Add member</div>
          <form onSubmit={addMember} style={{ display: "flex", gap: "8px", alignItems: "flex-end" }}>
            <div style={{ flex: 1 }}>
              <label style={{ fontSize: "12px", color: "var(--text-muted)", display: "block", marginBottom: "5px" }}>User</label>
              <select
                value={addUserId}
                onChange={e => setAddUserId(e.target.value)}
                style={{ width: "100%", padding: "8px 10px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", cursor: "pointer" }}
              >
                <option value="">Select a user…</option>
                {availableUsers.map(u => (
                  <option key={u.id} value={u.id}>{u.name} ({u.email})</option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ fontSize: "12px", color: "var(--text-muted)", display: "block", marginBottom: "5px" }}>Role</label>
              <select
                value={addRole}
                onChange={e => setAddRole(e.target.value)}
                style={{ padding: "8px 10px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", cursor: "pointer" }}
              >
                <option value="viewer">Viewer</option>
                <option value="editor">Editor</option>
                <option value="admin">Admin</option>
                <option value="owner">Owner</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={!addUserId || adding}
              style={{ padding: "8px 16px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "14px", cursor: "pointer", opacity: (!addUserId || adding) ? 0.6 : 1 }}
            >
              {adding ? "Adding…" : "Add"}
            </button>
          </form>
        </div>
      )}

      {availableUsers.length === 0 && members.length > 0 && (
        <div style={{ fontSize: "13px", color: "var(--text-muted)", borderTop: "1px solid var(--border)", paddingTop: "16px" }}>
          All available users are already members.
        </div>
      )}
    </div>
  );
}

// ── Integrations Tab ──────────────────────────────────────────────────────────

interface ChannelLink {
  id: string;
  channelId: string;
  channelName: string;
  webhookUrl: string;
}

function IntegrationsTab({ projectId }: { projectId: string }) {
  const [links, setLinks] = useState<ChannelLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [channelId, setChannelId] = useState("");
  const [channelName, setChannelName] = useState("");
  const [adding, setAdding] = useState(false);

  const defaultWebhookUrl = (typeof window !== "undefined"
    ? (process.env.NEXT_PUBLIC_MESSAGING_URL ?? "https://chat.vb.co")
    : "https://chat.vb.co") + "/api/messaging/webhooks/pm";

  useEffect(() => {
    apiFetch(`/api/pm/projects/${projectId}/channel-links`)
      .then((r) => r.json())
      .then((d: { links: ChannelLink[] }) => {
        setLinks(d.links ?? []);
        setLoading(false);
      });
  }, [projectId]);

  const addLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!channelId.trim() || !channelName.trim()) return;
    setAdding(true);
    const res = await apiFetch(`/api/pm/projects/${projectId}/channel-links`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channelId: channelId.trim(), channelName: channelName.trim(), webhookUrl: defaultWebhookUrl }),
    });
    const d = await res.json() as { link: ChannelLink };
    if (d.link) {
      setLinks((prev) => [...prev.filter((l) => l.id !== d.link.id), d.link]);
      setChannelId("");
      setChannelName("");
      setShowAdd(false);
    }
    setAdding(false);
  };

  const removeLink = async (linkId: string) => {
    await apiFetch(`/api/pm/projects/${projectId}/channel-links/${linkId}`, { method: "DELETE" });
    setLinks((prev) => prev.filter((l) => l.id !== linkId));
  };

  const inputStyle = { width: "100%", padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none" };

  if (loading) return <div style={{ color: "var(--text-muted)", fontSize: "14px" }}>Loading...</div>;

  return (
    <div>
      <div style={{ fontSize: "14px", fontWeight: 600, color: "var(--text-primary)", marginBottom: "8px" }}>
        Messaging Channel Links
      </div>
      <div style={{ fontSize: "13px", color: "var(--text-muted)", marginBottom: "16px" }}>
        Link this project to a erp.io Messaging channel. Task events (create, complete, update) will be posted as bot messages in the linked channel.
      </div>

      {links.length === 0 && !showAdd && (
        <div style={{ padding: "24px", textAlign: "center", background: "var(--bg)", borderRadius: "8px", border: "1px solid var(--border)", marginBottom: "16px" }}>
          <div style={{ fontSize: "24px", marginBottom: "8px" }}>💬</div>
          <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>No channels linked yet.</div>
        </div>
      )}

      {links.map((link) => (
        <div key={link.id} style={{ display: "flex", alignItems: "center", gap: "12px", padding: "12px 14px", background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "8px", marginBottom: "8px" }}>
          <span style={{ fontSize: "20px" }}>💬</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: "14px", fontWeight: 500, color: "var(--text-primary)" }}>{link.channelName}</div>
            <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>Channel ID: {link.channelId}</div>
          </div>
          <button onClick={() => removeLink(link.id)} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: "16px", padding: "2px 4px" }}>×</button>
        </div>
      ))}

      {showAdd ? (
        <form onSubmit={addLink} style={{ display: "flex", flexDirection: "column", gap: "12px", padding: "16px", background: "var(--bg)", borderRadius: "8px", border: "1px solid var(--border)" }}>
          <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>
            Open chat.vb.co → Channel Settings → Linked Projects to find the Channel ID.
          </div>
          <div>
            <label style={{ fontSize: "12px", color: "var(--text-muted)", display: "block", marginBottom: "5px", textTransform: "uppercase", fontWeight: 600 }}>Channel ID</label>
            <input value={channelId} onChange={(e) => setChannelId(e.target.value)} placeholder="UUID from chat.vb.co" style={inputStyle} />
          </div>
          <div>
            <label style={{ fontSize: "12px", color: "var(--text-muted)", display: "block", marginBottom: "5px", textTransform: "uppercase", fontWeight: 600 }}>Channel name (display)</label>
            <input value={channelName} onChange={(e) => setChannelName(e.target.value)} placeholder="e.g. #engineering-alerts" style={inputStyle} />
          </div>
          <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>Webhook URL: {defaultWebhookUrl}</div>
          <div style={{ display: "flex", gap: "8px" }}>
            <button type="button" onClick={() => setShowAdd(false)} style={{ padding: "7px 14px", border: "1px solid var(--border)", borderRadius: "6px", background: "transparent", color: "var(--text-secondary)", fontSize: "13px", cursor: "pointer" }}>Cancel</button>
            <button type="submit" disabled={adding || !channelId.trim() || !channelName.trim()} style={{ padding: "7px 14px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "13px", cursor: "pointer", opacity: (adding || !channelId.trim() || !channelName.trim()) ? 0.6 : 1 }}>
              {adding ? "Linking..." : "Link channel"}
            </button>
          </div>
        </form>
      ) : (
        <button onClick={() => setShowAdd(true)} style={{ padding: "8px 14px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "13px", cursor: "pointer", display: "flex", alignItems: "center", gap: "6px" }}>
          <span style={{ fontSize: "14px" }}>+</span> Link Messaging Channel
        </button>
      )}
    </div>
  );
}

// ── Automations Tab ───────────────────────────────────────────────────────────

const TRIGGER_OPTIONS = [
  { value: "task.created", label: "Task created" },
  { value: "task.completed", label: "Task completed" },
  { value: "task.overdue", label: "Task overdue" },
  { value: "task.assigned", label: "Task assigned" },
  { value: "status.changed", label: "Status changed" },
];

const ACTION_OPTIONS = [
  { value: "notify_channel", label: "Notify channel" },
  { value: "assign_user", label: "Assign person" },
  { value: "change_status", label: "Change status" },
  { value: "move_section", label: "Move to section" },
  { value: "add_label", label: "Add label" },
];

// Only the statuses a task can actually have (lib/pm/task-status).
const STATUS_OPTIONS = [
  { value: "not_started", label: "Not started" },
  { value: "in_progress", label: "In progress" },
  { value: "blocked", label: "Blocked" },
  { value: "completed", label: "Completed" },
];

const labelOf = (opts: { value: string; label: string }[], v: string | undefined) => opts.find(o => o.value === v)?.label ?? v ?? "";

/** Where "Notify channel" will post, so the rule's effect is never a surprise. */
function useChannelTarget(projectId: string) {
  const [target, setTarget] = useState<{ linked: boolean; name: string | null } | null>(null);
  useEffect(() => {
    Promise.all([
      apiFetch(`/api/pm/projects/${projectId}/settings`).then(r => r.json()).catch(() => ({})),
      apiFetch(`/api/pm/projects/${projectId}/channel-links`).then(r => r.json()).catch(() => ({})),
    ]).then(([s, l]) => {
      const channel = s?.settings?.messagingChannelId as string | null | undefined;
      const links = (l?.links ?? []) as Array<{ channelName: string }>;
      setTarget({ linked: !!channel || links.length > 0, name: links[0]?.channelName ?? (channel ? `#${channel}` : null) });
    });
  }, [projectId]);
  return target;
}

function AutomationsTab({ projectId }: { projectId: string }) {
  const [automations, setAutomations] = useState<Automation[]>([]);
  const [showNew, setShowNew] = useState(false);
  const [users, setUsers] = useState<OrgUser[]>([]);
  const [sectionOpts, setSectionOpts] = useState<SectionOpt[]>([]);
  const [error, setError] = useState("");
  const channel = useChannelTarget(projectId);

  useEffect(() => {
    apiFetch(`/api/pm/projects/${projectId}/automations`).then(r => r.json()).then(d => setAutomations(d.automations ?? []));
    apiFetch(`/api/pm/admin/users`).then(r => r.json()).then(d => setUsers(d.users ?? [])).catch(() => {});
    apiFetch(`/api/pm/projects/${projectId}/sections`).then(r => r.json()).then(d => setSectionOpts(d.sections ?? [])).catch(() => {});
  }, [projectId]);

  const toggle = async (id: string) => {
    const res = await apiFetch(`/api/pm/automations/${id}/toggle`, { method: "PATCH" });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setError(d.error ?? "Could not change the rule"); return; }
    setError("");
    setAutomations(a => a.map(x => x.id === id ? d.automation : x));
  };

  const remove = async (auto: Automation) => {
    if (!confirm(`Delete the rule "${auto.name}"?`)) return;
    const res = await apiFetch(`/api/pm/automations/${auto.id}`, { method: "DELETE" });
    if (!res.ok) { const d = await res.json().catch(() => ({})); setError(d.error ?? "Could not delete the rule"); return; }
    setError("");
    setAutomations(a => a.filter(x => x.id !== auto.id));
  };

  const describeAction = (a: Automation) => {
    const p = a.actionParams ?? {};
    switch (a.actionType) {
      case "assign_user": return `assign ${users.find(u => u.id === p.userId)?.name ?? "a person"}`;
      case "change_status": return `set status to ${labelOf(STATUS_OPTIONS, p.status as string)}`;
      case "move_section": return `move to ${sectionOpts.find(s => s.id === p.sectionId)?.name ?? "a section"}`;
      case "add_label": return `add label "${p.label as string}"`;
      case "notify_channel": return channel?.linked ? `post to ${channel.name ?? "the linked channel"}` : "notify project members (no channel linked)";
      default: return a.actionType;
    }
  };
  const describeTrigger = (a: Automation) => {
    const base = labelOf(TRIGGER_OPTIONS, a.triggerType);
    const to = a.triggerConditions?.value;
    return a.triggerType === "status.changed" && to ? `Status changes to ${labelOf(STATUS_OPTIONS, to)}` : base;
  };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px", gap: "12px" }}>
        <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>
          Rules run on every task in this project, however it is created or changed — the app, the board, bulk edits, imports, forms and chat.
        </div>
        <button onClick={() => setShowNew(true)} style={{ padding: "8px 14px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "13px", cursor: "pointer", flexShrink: 0 }}>+ Add Rule</button>
      </div>
      {error && <div role="alert" style={{ marginBottom: "12px", fontSize: "13px", color: "#dc2626" }}>{error}</div>}
      {automations.length === 0 ? (
        <div style={{ textAlign: "center", padding: "40px 0", color: "var(--text-muted)" }}>
          <div style={{ fontSize: "32px", marginBottom: "8px" }}>&#9889;</div>
          <div>No automations yet. Create rules to automate your workflow.</div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {automations.map(auto => (
            <div key={auto.id} style={{ display: "flex", alignItems: "center", gap: "12px", padding: "14px 16px", background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "8px" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: "14px", fontWeight: 500, color: "var(--text-primary)" }}>{auto.name}</div>
                <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                  When: {describeTrigger(auto)} &rarr; Then: {describeAction(auto)}
                  {auto.lastRunAt && <span> &middot; Last run {new Date(auto.lastRunAt).toLocaleDateString()}</span>}
                  {auto.runCount > 0 && <span> &middot; {auto.runCount} runs</span>}
                </div>
              </div>
              <div
                role="switch" aria-checked={auto.isEnabled} title={auto.isEnabled ? "On — click to pause" : "Paused — click to turn on"}
                style={{ display: "flex", alignItems: "center", gap: "2px", background: auto.isEnabled ? "var(--positive)" : "var(--border)", borderRadius: "20px", padding: "2px", width: "36px", cursor: "pointer", transition: "background 0.2s", flexShrink: 0 }}
                onClick={() => toggle(auto.id)}
              >
                <div style={{ width: "16px", height: "16px", background: "white", borderRadius: "50%", marginLeft: auto.isEnabled ? "16px" : "0", transition: "margin 0.2s" }} />
              </div>
              <button onClick={() => remove(auto)} title="Delete rule" style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: "16px", padding: "2px 4px", flexShrink: 0 }}>×</button>
            </div>
          ))}
        </div>
      )}
      {showNew && (
        <NewAutomationModal
          projectId={projectId}
          users={users}
          sections={sectionOpts}
          channel={channel}
          onClose={() => setShowNew(false)}
          onCreated={(a) => { setAutomations(prev => [...prev, a]); setShowNew(false); }}
        />
      )}
    </div>
  );
}

// ── New Automation Modal ──────────────────────────────────────────────────────

function NewAutomationModal({ projectId, users, sections, channel, onClose, onCreated }: {
  projectId: string; users: OrgUser[]; sections: SectionOpt[];
  channel: { linked: boolean; name: string | null } | null;
  onClose: () => void; onCreated: (a: Automation) => void;
}) {
  const [name, setName] = useState("");
  const [triggerType, setTriggerType] = useState("task.created");
  const [triggerStatus, setTriggerStatus] = useState("");
  const [actionType, setActionType] = useState("notify_channel");
  const [message, setMessage] = useState("");
  const [assignUserId, setAssignUserId] = useState("");
  const [userSearch, setUserSearch] = useState("");
  const [changeStatus, setChangeStatus] = useState("in_progress");
  const [sectionId, setSectionId] = useState("");
  const [label, setLabel] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const activeUsers = users.filter(u => u.status === "active");
  const matchingUsers = activeUsers.filter(u =>
    !userSearch || u.name.toLowerCase().includes(userSearch.toLowerCase()) || u.email.toLowerCase().includes(userSearch.toLowerCase()));

  const buildActionParams = () => {
    switch (actionType) {
      case "notify_channel": return message.trim() ? { message: message.trim() } : {};
      case "assign_user": return { userId: assignUserId };
      case "change_status": return { status: changeStatus };
      case "move_section": return { sectionId };
      case "add_label": return { label: label.trim() };
      default: return {};
    }
  };
  const ready = !!name.trim()
    && (actionType !== "assign_user" || !!assignUserId)
    && (actionType !== "move_section" || !!sectionId)
    && (actionType !== "add_label" || !!label.trim());

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setLoading(true); setError("");
    const res = await apiFetch(`/api/pm/projects/${projectId}/automations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name.trim(),
        triggerType,
        actionType,
        triggerConditions: triggerType === "status.changed" && triggerStatus ? { value: triggerStatus } : {},
        actionParams: buildActionParams(),
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (d.automation) {
      onCreated(d.automation);
    } else {
      const fieldErrors = d.details?.fieldErrors ? Object.values(d.details.fieldErrors).flat().join(", ") : "";
      setError(d.error === "Validation error" && fieldErrors ? fieldErrors : d.error ?? "Failed to create automation");
      setLoading(false);
    }
  };

  const inputStyle = { width: "100%", padding: "8px 12px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none", boxSizing: "border-box" as const };
  const labelStyle = { fontSize: "12px", color: "var(--text-muted)", display: "block" as const, marginBottom: "5px" };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 }} onClick={onClose}>
      <div style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "12px", padding: "24px", width: "460px", maxHeight: "90vh", overflowY: "auto", boxShadow: "0 20px 60px rgba(0,0,0,0.15)" }} onClick={e => e.stopPropagation()}>
        <h3 style={{ fontSize: "16px", fontWeight: 600, marginBottom: "20px", color: "var(--text-primary)" }}>New Automation Rule</h3>
        <form onSubmit={submit}>
          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            <div>
              <label style={labelStyle}>Rule name</label>
              <input autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Notify on task complete" style={inputStyle} />
            </div>
            <div>
              <label style={labelStyle}>When (trigger)</label>
              <select value={triggerType} onChange={e => setTriggerType(e.target.value)} style={{ ...inputStyle, cursor: "pointer" }}>
                {TRIGGER_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            {triggerType === "status.changed" && (
              <div>
                <label style={labelStyle}>Changes to</label>
                <select value={triggerStatus} onChange={e => setTriggerStatus(e.target.value)} style={{ ...inputStyle, cursor: "pointer" }}>
                  <option value="">Any status</option>
                  {STATUS_OPTIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </div>
            )}
            {triggerType === "task.overdue" && (
              <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>Runs once when a task passes its due date (checked by the scheduled overdue sweep).</div>
            )}
            <div>
              <label style={labelStyle}>Then (action)</label>
              <select value={actionType} onChange={e => setActionType(e.target.value)} style={{ ...inputStyle, cursor: "pointer" }}>
                {ACTION_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>

            {/* Action config */}
            {actionType === "notify_channel" && (
              <div>
                <label style={labelStyle}>Message (optional)</label>
                <input value={message} onChange={e => setMessage(e.target.value)} maxLength={500} placeholder="Defaults to the rule name" style={inputStyle} />
                <div style={{ fontSize: "12px", color: channel?.linked ? "var(--text-muted)" : "#b45309", marginTop: "6px" }}>
                  {channel === null
                    ? "Checking for a linked channel…"
                    : channel.linked
                      ? `Posts to ${channel.name ?? "the project's linked messaging channel"}.`
                      : "No messaging channel is linked to this project, so project members will get an Inbox notification instead. Link one under Messaging or Integrations."}
                </div>
              </div>
            )}
            {actionType === "assign_user" && (
              <div>
                <label style={labelStyle}>Person to assign</label>
                <input value={userSearch} onChange={e => setUserSearch(e.target.value)} placeholder="Search people…" style={{ ...inputStyle, marginBottom: "6px" }} />
                <div style={{ maxHeight: "160px", overflowY: "auto", border: "1px solid var(--border)", borderRadius: "6px" }}>
                  {matchingUsers.length === 0 && <div style={{ padding: "8px 10px", fontSize: "13px", color: "var(--text-muted)" }}>No one matches.</div>}
                  {matchingUsers.map(u => (
                    <label key={u.id} style={{ display: "flex", alignItems: "center", gap: "8px", padding: "6px 10px", cursor: "pointer", fontSize: "13px", color: "var(--text-primary)", background: assignUserId === u.id ? "var(--accent-subtle, #eff6ff)" : "transparent" }}>
                      <input type="radio" name="assign-user" checked={assignUserId === u.id} onChange={() => setAssignUserId(u.id)} style={{ accentColor: "var(--accent)" }} />
                      <span>{u.name}</span>
                      <span style={{ color: "var(--text-muted)", fontSize: "12px" }}>{u.email}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            {actionType === "change_status" && (
              <div>
                <label style={labelStyle}>Change to status</label>
                <select value={changeStatus} onChange={e => setChangeStatus(e.target.value)} style={{ ...inputStyle, cursor: "pointer" }}>
                  {STATUS_OPTIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </div>
            )}
            {actionType === "move_section" && (
              <div>
                <label style={labelStyle}>Move to section</label>
                <select value={sectionId} onChange={e => setSectionId(e.target.value)} style={{ ...inputStyle, cursor: "pointer" }}>
                  <option value="">Choose a section…</option>
                  {sections.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                {sections.length === 0 && <div style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "6px" }}>This project has no sections yet — add one from the List or Board view.</div>}
              </div>
            )}
            {actionType === "add_label" && (
              <div>
                <label style={labelStyle}>Label to add</label>
                <input value={label} onChange={e => setLabel(e.target.value)} maxLength={50} placeholder="e.g. needs-review" style={inputStyle} />
              </div>
            )}

            {error && <div style={{ color: "#ef4444", fontSize: "13px" }}>{error}</div>}
          </div>

          <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "20px" }}>
            <button type="button" onClick={onClose} style={{ padding: "8px 16px", border: "1px solid var(--border)", borderRadius: "6px", background: "transparent", color: "var(--text-secondary)", fontSize: "14px", cursor: "pointer" }}>Cancel</button>
            <button type="submit" disabled={loading || !ready} style={{ padding: "8px 16px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "14px", cursor: "pointer", opacity: (loading || !ready) ? 0.6 : 1 }}>
              {loading ? "Creating…" : "Create Rule"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Import Tab ────────────────────────────────────────────────────────────────

function ImportTab({ projectId }: { projectId: string }) {
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<{ imported: number; errors: Array<{ row: number; reason: string }> } | null>(null);
  const [error, setError] = useState("");
  const inputRef = useState<HTMLInputElement | null>(null);

  const upload = async (file: File) => {
    if (!file.name.endsWith('.csv')) { setError('Please upload a .csv file'); return; }
    setUploading(true); setError(""); setResult(null);
    const form = new FormData();
    form.append('file', file);
    try {
      const res = await apiFetch(`/api/pm/projects/${projectId}/import`, { method: 'POST', body: form });
      const d = await res.json();
      if (!res.ok) { setError(d.error ?? 'Import failed'); return; }
      setResult(d);
    } catch {
      setError('Network error — please try again');
    } finally {
      setUploading(false);
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) upload(file);
  };

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) upload(file);
    e.target.value = '';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--text-primary)' }}>Import tasks from CSV</div>
          <div style={{ fontSize: '13px', color: 'var(--text-muted)', marginTop: '4px' }}>
            Upload a CSV file to bulk-create tasks. Columns: title, description, assignee_email, due_date, priority, status, labels, section_name, estimated_minutes
          </div>
        </div>
        <a
          href={withBase(`/api/pm/projects/${projectId}/import`)}
          download
          style={{ padding: '6px 14px', fontSize: '13px', background: 'none', border: '1px solid var(--border)', borderRadius: '6px', color: 'var(--text-secondary)', textDecoration: 'none', whiteSpace: 'nowrap' }}
        >
          Download template
        </a>
      </div>

      {/* Dropzone */}
      <div
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => document.getElementById('csv-import-input')?.click()}
        style={{
          border: `2px dashed ${dragging ? 'var(--accent)' : 'var(--border)'}`,
          borderRadius: '10px', padding: '40px 20px', textAlign: 'center', cursor: 'pointer',
          background: dragging ? 'var(--accent-subtle, #eff6ff)' : 'var(--bg)',
          transition: 'all 0.15s',
        }}
      >
        <input id="csv-import-input" type="file" accept=".csv" style={{ display: 'none' }} onChange={onFileChange} />
        {uploading ? (
          <div style={{ color: 'var(--text-muted)', fontSize: '14px' }}>
            <div style={{ fontSize: '24px', marginBottom: '8px' }}>⏳</div>
            Importing tasks…
          </div>
        ) : (
          <>
            <div style={{ fontSize: '32px', marginBottom: '10px' }}>📁</div>
            <div style={{ fontSize: '14px', fontWeight: 500, color: 'var(--text-primary)' }}>
              Drop a CSV here, or click to browse
            </div>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>Supports .csv files up to 10MB</div>
          </>
        )}
      </div>

      {error && (
        <div style={{ padding: '12px 16px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', fontSize: '13px', color: '#dc2626' }}>
          {error}
        </div>
      )}

      {result && (
        <div>
          <div style={{ padding: '12px 16px', background: 'var(--positive-subtle, #f0fdf4)', border: '1px solid #bbf7d0', borderRadius: '8px', fontSize: '14px', color: '#15803d', marginBottom: result.errors.length > 0 ? '12px' : '0' }}>
            ✓ {result.imported} task{result.imported !== 1 ? 's' : ''} imported successfully
            {result.errors.length > 0 && ` · ${result.errors.length} row${result.errors.length !== 1 ? 's' : ''} skipped`}
          </div>
          {result.errors.length > 0 && (
            <div>
              <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '8px' }}>Skipped rows</div>
              <div style={{ border: '1px solid var(--border)', borderRadius: '8px', overflow: 'hidden' }}>
                {result.errors.map((e, i) => (
                  <div key={i} style={{ display: 'flex', gap: '16px', padding: '8px 12px', borderBottom: i < result.errors.length - 1 ? '1px solid var(--border)' : 'none', fontSize: '13px' }}>
                    <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>Row {e.row}</span>
                    <span style={{ color: 'var(--text-secondary)' }}>{e.reason}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
