"use client";

import { useMemo, useEffect, useState } from "react";
import { UserAvatar } from "@/components/pm/UserAvatar";

export interface OrgPerson { id: string; name: string; email: string; avatarUrl?: string | null; }

/**
 * Pick one person from the organization by name or email. A filter box over
 * a short list of avatar + name + email rows: the org's people, minus
 * `exclude` (for a workspace, the people already in it).
 */
export function PersonPicker({
  people, exclude, value, onChange, autoFocus,
}: {
  people: OrgPerson[];
  exclude?: Set<string>;
  value: string;
  onChange: (userId: string) => void;
  autoFocus?: boolean;
}) {
  const [q, setQ] = useState("");
  // After the parent adds the person and resets the selection, start the search over.
  useEffect(() => { if (!value) setQ(""); }, [value]);
  const options = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return people
      .filter(p => !exclude?.has(p.id))
      .filter(p => !needle || p.name.toLowerCase().includes(needle) || p.email.toLowerCase().includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [people, exclude, q]);

  return (
    <div style={{ border: "1px solid var(--border)", borderRadius: "6px", background: "var(--bg)", overflow: "hidden" }}>
      <input
        autoFocus={autoFocus}
        value={q}
        onChange={e => setQ(e.target.value)}
        placeholder="Search people by name or email…"
        aria-label="Search people"
        style={{ width: "100%", padding: "8px 10px", border: "none", borderBottom: "1px solid var(--border)", fontSize: "13px", background: "transparent", color: "var(--text-primary)", outline: "none", boxSizing: "border-box" }}
      />
      <div role="listbox" style={{ maxHeight: "220px", overflowY: "auto" }}>
        {options.length === 0 && (
          <div style={{ padding: "10px 12px", fontSize: "12px", color: "var(--text-muted)" }}>
            {people.length === 0 ? "No people found in this organization." : "No one matches, or everyone is already a member."}
          </div>
        )}
        {options.map(p => {
          const selected = p.id === value;
          return (
            <button
              key={p.id}
              type="button"
              role="option"
              aria-selected={selected}
              onClick={() => onChange(p.id)}
              style={{
                display: "flex", alignItems: "center", gap: "10px", width: "100%", padding: "7px 10px",
                border: "none", textAlign: "left", cursor: "pointer",
                background: selected ? "var(--accent-subtle, rgba(47,92,255,0.08))" : "transparent",
              }}
            >
              <UserAvatar userId={p.id} name={p.name} avatarUrl={p.avatarUrl} size={26} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: "13px", fontWeight: 500, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                <span style={{ display: "block", fontSize: "11.5px", color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.email}</span>
              </span>
              {selected && <span style={{ color: "var(--accent)", fontSize: "13px" }}>✓</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A workspace member: avatar, name and email, never a raw user id. */
export function PersonRow({
  userId, name, email, avatarUrl, size = 28, trailing,
}: {
  userId: string; name: string | null; email: string | null; avatarUrl?: string | null;
  size?: number; trailing?: React.ReactNode;
}) {
  const display = name || email || "Former member";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
      <UserAvatar userId={userId} name={display} avatarUrl={avatarUrl} size={size} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: "13px", fontWeight: 500, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{display}</div>
        {email && name && <div style={{ fontSize: "11.5px", color: "var(--text-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{email}</div>}
      </div>
      {trailing}
    </div>
  );
}
