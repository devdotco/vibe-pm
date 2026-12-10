"use client";
import { useState, useEffect, use } from "react";
import { apiFetch, withBase } from "@/lib/base-path";
import { PersonPicker, PersonRow } from "@/components/pm/PersonPicker";

interface Team { id: string; name: string; icon: string | null; description: string | null; }
interface Project { id: string; name: string; color: string; status: string; teamId: string | null; }
interface Member {
  id: string; teamId: string; userId: string; role: string; joinedAt: string;
  name: string | null; email: string | null; avatarUrl: string | null;
}
interface OrgUser { id: string; name: string; email: string; avatarUrl: string | null; }

const EMOJIS = ["🏢", "🚀", "💡", "🎯", "⚡", "🌱", "🔥", "💼"];

export default function WorkspaceDetailPage({ params }: { params: Promise<{ teamId: string }> }) {
  const { teamId } = use(params);
  const [team, setTeam] = useState<Team | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [availableProjects, setAvailableProjects] = useState<Project[]>([]);
  const [addingProject, setAddingProject] = useState(false);
  const [moveProjectId, setMoveProjectId] = useState("");
  const [movingProject, setMovingProject] = useState(false);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [allUsers, setAllUsers] = useState<OrgUser[]>([]);
  const [tab, setTab] = useState<"projects" | "members" | "settings">("projects");
  const [loading, setLoading] = useState(true);

  // settings edit state
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editIcon, setEditIcon] = useState("🏢");
  const [saving, setSaving] = useState(false);

  // add member state
  const [addUserId, setAddUserId] = useState("");
  const [addRole, setAddRole] = useState("member");
  const [addingMember, setAddingMember] = useState(false);

  useEffect(() => {
    Promise.all([
      apiFetch(`/api/pm/teams/${teamId}`).then(r => r.json()),
      apiFetch(`/api/pm/teams/${teamId}/projects`).then(r => r.json()),
      apiFetch(`/api/pm/teams/${teamId}/members`).then(r => r.json()),
      apiFetch("/api/pm/admin/users").then(r => r.json()),
    ]).then(([td, pd, md, ud]) => {
      setTeam(td.team);
      setEditName(td.team?.name ?? "");
      setEditDesc(td.team?.description ?? "");
      setEditIcon(td.team?.icon ?? "🏢");
      setProjects(pd.projects ?? []);
      setAvailableProjects(pd.available ?? []);
      setMembers(md.members ?? []);
      setAllUsers(ud.users ?? []);
      setLoading(false);
    });
  }, [teamId]);

  const saveSettings = async () => {
    setSaving(true);
    const res = await apiFetch(`/api/pm/teams/${teamId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: editName.trim(), description: editDesc.trim() || null, icon: editIcon }),
    });
    const d = await res.json();
    if (d.team) setTeam(d.team);
    setSaving(false);
  };

  const addMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addUserId) return;
    setAddingMember(true);
    const res = await apiFetch(`/api/pm/teams/${teamId}/members`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: addUserId, role: addRole }),
    });
    const d = await res.json().catch(() => ({}));
    if (d.member) { setMembers(prev => [...prev, d.member]); setAddUserId(""); setMemberError(null); }
    else setMemberError(d.error ?? "Could not add that person.");
    setAddingMember(false);
  };

  const removeMember = async (m: Member) => {
    if (!window.confirm(`Remove ${m.name ?? m.email ?? "this member"} from ${team?.name ?? "the workspace"}?`)) return;
    const res = await apiFetch(`/api/pm/teams/${teamId}/members/${m.userId}`, { method: "DELETE" });
    if (res.ok) setMembers(prev => prev.filter(x => x.id !== m.id));
    else setMemberError("Could not remove that member.");
  };

  /** Move one of the org's projects into this workspace. */
  const moveProjectIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moveProjectId) return;
    setMovingProject(true);
    setProjectError(null);
    const res = await apiFetch(`/api/pm/teams/${teamId}/projects`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId: moveProjectId }),
    });
    const d = await res.json().catch(() => ({}));
    setMovingProject(false);
    if (!res.ok || !d.project) { setProjectError(d.error ?? "Could not move that project."); return; }
    setProjects(prev => [...prev, d.project].sort((a, b) => a.name.localeCompare(b.name)));
    setAvailableProjects(prev => prev.filter(p => p.id !== d.project.id));
    setMoveProjectId("");
    setAddingProject(false);
  };

  const moveProjectOut = async (p: Project) => {
    if (!window.confirm(`Take "${p.name}" out of ${team?.name ?? "this workspace"}? The project itself is kept.`)) return;
    const res = await apiFetch(`/api/pm/teams/${teamId}/projects?projectId=${encodeURIComponent(p.id)}`, { method: "DELETE" });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.project) { setProjectError(d.error ?? "Could not remove that project."); return; }
    setProjects(prev => prev.filter(x => x.id !== p.id));
    setAvailableProjects(prev => [...prev, d.project].sort((a, b) => a.name.localeCompare(b.name)));
  };

  if (loading) return <div style={{ padding: "32px", color: "var(--text-muted)" }}>Loading…</div>;
  if (!team) return (
    <div style={{ padding: "32px", color: "var(--text-muted)" }}>
      Workspace not found. <a href={withBase("/workspaces")} style={{ color: "var(--accent)" }}>All workspaces</a>
    </div>
  );

  const memberUserIds = new Set(members.map(m => m.userId));

  const inputStyle: React.CSSProperties = {
    width: "100%", padding: "8px 12px", border: "1px solid var(--border)",
    borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", outline: "none",
  };

  return (
    <div style={{ maxWidth: "760px", margin: "0 auto", padding: "32px 24px" }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: "14px", marginBottom: "28px" }}>
        <span style={{ fontSize: "32px" }}>{team.icon ?? "🏢"}</span>
        <div>
          <h1 style={{ fontSize: "20px", fontWeight: 700, color: "var(--text-primary)" }}>{team.name}</h1>
          {team.description && <div style={{ fontSize: "13px", color: "var(--text-muted)", marginTop: "2px" }}>{team.description}</div>}
        </div>
        <a href={withBase("/workspaces")} style={{ marginLeft: "auto", fontSize: "13px", color: "var(--text-muted)", textDecoration: "none" }}>← All Workspaces</a>
      </div>

      {/* Tabs */}
      <div style={{ display: "flex", gap: "4px", marginBottom: "24px", borderBottom: "1px solid var(--border)" }}>
        {(["projects", "members", "settings"] as const).map(t => (
          <button key={t} onClick={() => setTab(t)} style={{
            padding: "8px 16px", border: "none", background: "none", cursor: "pointer", fontSize: "14px",
            color: tab === t ? "var(--accent)" : "var(--text-secondary)",
            borderBottom: tab === t ? "2px solid var(--accent)" : "2px solid transparent",
            fontWeight: tab === t ? 600 : 400, textTransform: "capitalize",
          }}>
            {t}{t === "projects" ? ` (${projects.length})` : t === "members" ? ` (${members.length})` : ""}
          </button>
        ))}
      </div>

      {/* Projects tab */}
      {tab === "projects" && (
        <div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", marginBottom: "12px" }}>
            {!addingProject && (
              <button
                onClick={() => { setAddingProject(true); setProjectError(null); }}
                style={{ padding: "6px 12px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "13px", cursor: "pointer" }}
              >
                + Add project
              </button>
            )}
          </div>
          {addingProject && (
            <form onSubmit={moveProjectIn} style={{ display: "flex", gap: "8px", alignItems: "center", marginBottom: "16px", padding: "12px", background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "8px" }}>
              {availableProjects.length === 0 ? (
                <div style={{ flex: 1, fontSize: "13px", color: "var(--text-muted)" }}>Every project you can see is already in this workspace.</div>
              ) : (
                <select autoFocus value={moveProjectId} onChange={e => setMoveProjectId(e.target.value)} style={{ ...inputStyle, flex: 1 }} aria-label="Project to move into this workspace">
                  <option value="">Move an existing project here…</option>
                  {availableProjects.map(p => (
                    <option key={p.id} value={p.id}>{p.name}{p.teamId ? " (in another workspace)" : ""}</option>
                  ))}
                </select>
              )}
              <button type="submit" disabled={!moveProjectId || movingProject} style={{ padding: "8px 14px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "13px", cursor: "pointer", opacity: (!moveProjectId || movingProject) ? 0.6 : 1 }}>
                {movingProject ? "Moving…" : "Add"}
              </button>
              <button type="button" onClick={() => { setAddingProject(false); setMoveProjectId(""); }} style={{ padding: "8px 12px", background: "transparent", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "13px", color: "var(--text-secondary)", cursor: "pointer" }}>
                Cancel
              </button>
            </form>
          )}
          {projectError && <div style={{ fontSize: "12px", color: "var(--negative, #bf2434)", marginBottom: "10px" }}>{projectError}</div>}
          {projects.length === 0 ? (
            <div style={{ textAlign: "center", padding: "48px 0", color: "var(--text-muted)" }}>
              <div style={{ fontSize: "32px", marginBottom: "8px" }}>📂</div>
              <div style={{ fontSize: "14px" }}>No projects in this workspace yet.</div>
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: "12px" }}>
              {projects.map(p => (
                <div key={p.id} style={{ display: "flex", alignItems: "center", gap: "12px", padding: "14px 16px", background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "8px" }}>
                  <span style={{ width: "10px", height: "10px", borderRadius: "50%", background: p.color, flexShrink: 0 }} />
                  <a href={withBase(`/projects/${p.id}`)} style={{ fontSize: "14px", fontWeight: 500, color: "var(--text-primary)", textDecoration: "none", flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</a>
                  <span style={{ fontSize: "11px", color: "var(--text-muted)", padding: "2px 6px", border: "1px solid var(--border)", borderRadius: "4px" }}>{p.status}</span>
                  <button onClick={() => moveProjectOut(p)} title="Remove from workspace" aria-label={`Remove ${p.name} from workspace`} style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: "16px", padding: "0 2px" }}>×</button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Members tab */}
      {tab === "members" && (
        <div>
          <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "24px" }}>
            {members.map(m => {
              // Prefer the joined user row; fall back to the org list.
              const u = allUsers.find(u => u.id === m.userId);
              return (
                <div key={m.id} style={{ padding: "12px 14px", background: "var(--bg-elevated)", border: "1px solid var(--border)", borderRadius: "8px" }}>
                  <PersonRow
                    userId={m.userId}
                    name={m.name ?? u?.name ?? null}
                    email={m.email ?? u?.email ?? null}
                    avatarUrl={m.avatarUrl ?? u?.avatarUrl ?? null}
                    size={32}
                    trailing={
                      <>
                        <span style={{ fontSize: "12px", color: "var(--text-muted)", padding: "2px 8px", border: "1px solid var(--border)", borderRadius: "4px", textTransform: "capitalize" }}>{m.role}</span>
                        <button onClick={() => removeMember(m)} title="Remove from workspace" aria-label="Remove from workspace" style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", fontSize: "16px", padding: "0 2px" }}>×</button>
                      </>
                    }
                  />
                </div>
              );
            })}
          </div>

            <div style={{ borderTop: "1px solid var(--border)", paddingTop: "20px" }}>
              <div style={{ fontSize: "14px", fontWeight: 600, color: "var(--text-primary)", marginBottom: "12px" }}>Add member</div>
              {memberError && <div style={{ fontSize: "12px", color: "var(--negative, #bf2434)", marginBottom: "10px" }}>{memberError}</div>}
              <form onSubmit={addMember} style={{ display: "flex", gap: "8px", alignItems: "flex-start" }}>
                <div style={{ flex: 1 }}>
                  <PersonPicker people={allUsers} exclude={memberUserIds} value={addUserId} onChange={setAddUserId} />
                </div>
                <div>
                  <select value={addRole} onChange={e => setAddRole(e.target.value)} style={{ padding: "8px 10px", border: "1px solid var(--border)", borderRadius: "6px", fontSize: "14px", background: "var(--bg)", color: "var(--text-primary)", cursor: "pointer" }}>
                    <option value="member">Member</option>
                    <option value="admin">Admin</option>
                    <option value="owner">Owner</option>
                  </select>
                </div>
                <button type="submit" disabled={!addUserId || addingMember} style={{ padding: "8px 16px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "14px", cursor: "pointer", opacity: (!addUserId || addingMember) ? 0.6 : 1 }}>
                  {addingMember ? "Adding…" : "Add"}
                </button>
              </form>
            </div>
        </div>
      )}

      {/* Settings tab */}
      {tab === "settings" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "16px", maxWidth: "480px" }}>
          <label>
            <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px", textTransform: "uppercase" }}>Icon</div>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              {EMOJIS.map(e => (
                <button key={e} onClick={() => setEditIcon(e)} style={{
                  width: "36px", height: "36px", borderRadius: "8px", border: `2px solid ${editIcon === e ? "var(--accent)" : "var(--border)"}`,
                  background: editIcon === e ? "var(--accent-subtle)" : "var(--bg)", cursor: "pointer", fontSize: "18px",
                }}>
                  {e}
                </button>
              ))}
            </div>
          </label>
          <label>
            <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px", textTransform: "uppercase" }}>Name</div>
            <input value={editName} onChange={e => setEditName(e.target.value)} style={inputStyle} />
          </label>
          <label>
            <div style={{ fontSize: "12px", fontWeight: 600, color: "var(--text-muted)", marginBottom: "6px", textTransform: "uppercase" }}>Description</div>
            <textarea value={editDesc} onChange={e => setEditDesc(e.target.value)} rows={3}
              style={{ ...inputStyle, resize: "vertical", fontFamily: "inherit" }} />
          </label>
          <button onClick={saveSettings} disabled={saving || !editName.trim()} style={{ padding: "8px 16px", background: "var(--accent)", color: "white", border: "none", borderRadius: "6px", fontSize: "14px", cursor: "pointer", alignSelf: "flex-start", opacity: (saving || !editName.trim()) ? 0.6 : 1 }}>
            {saving ? "Saving…" : "Save Changes"}
          </button>
        </div>
      )}
    </div>
  );
}
