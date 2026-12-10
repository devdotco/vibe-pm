"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { format, parseISO } from "date-fns";
import { apiFetch } from "@/lib/base-path";
import { taskHref } from "@/lib/pm/my-tasks";

interface FileRow {
  id: string; filename: string; fileType: string; fileSize: number | null; url: string; createdAt: string;
  taskId: string; taskTitle: string; projectId: string; projectName: string; projectColor: string;
}

function formatSize(bytes: number | null): string {
  if (bytes == null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Attachments on the person's tasks, newest first, filtered by the page's search box. */
export function MyTasksFiles({ query }: { query: string }) {
  const [files, setFiles] = useState<FileRow[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    apiFetch("/api/pm/tasks/my/files")
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((d: { files: FileRow[]; truncated?: boolean }) => { setFiles(d.files ?? []); setTruncated(!!d.truncated); })
      .catch(() => setError(true));
  }, []);

  if (error) return <div style={{ padding: "32px", color: "var(--text-muted)", textAlign: "center" }}>Could not load files.</div>;
  if (!files) return <div style={{ padding: "32px", color: "var(--text-muted)", textAlign: "center" }}>Loading…</div>;

  const q = query.trim().toLowerCase();
  const shown = q
    ? files.filter(f => f.filename.toLowerCase().includes(q) || f.taskTitle.toLowerCase().includes(q) || f.projectName.toLowerCase().includes(q))
    : files;

  if (shown.length === 0) {
    return (
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "10px", padding: "60px", color: "var(--text-muted)" }}>
        <div style={{ fontSize: "36px" }}>📎</div>
        <div style={{ fontSize: "15px", fontWeight: 500, color: "var(--text-primary)" }}>{q ? "No files match your search" : "No files yet"}</div>
        <div style={{ fontSize: "13px" }}>{q ? "Try a different search." : "Files attached to your tasks will show up here."}</div>
      </div>
    );
  }

  const th: React.CSSProperties = { fontSize: "11px", fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em", padding: "8px 12px", textAlign: "left", whiteSpace: "nowrap" };
  const td: React.CSSProperties = { fontSize: "13px", padding: "9px 12px", borderBottom: "1px solid var(--border)", color: "var(--text-primary)", verticalAlign: "middle" };

  return (
    <div>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead style={{ position: "sticky", top: 0, background: "var(--bg-elevated)", zIndex: 1 }}>
          <tr style={{ borderBottom: "1px solid var(--border)" }}>
            <th style={th}>File</th><th style={th}>Task</th><th style={th}>Project</th><th style={th}>Added</th><th style={th}><span style={{ position: "absolute", left: "-9999px" }}>Download</span></th>
          </tr>
        </thead>
        <tbody>
          {shown.map(f => (
            <tr key={f.id}>
              <td style={td}>
                <a href={f.url} target="_blank" rel="noopener noreferrer" style={{ color: "var(--text-primary)", textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "6px" }}>
                  <span aria-hidden>📄</span>
                  <span style={{ maxWidth: "280px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.filename}</span>
                </a>
                {f.fileSize != null && <span style={{ marginLeft: "8px", fontSize: "11px", color: "var(--text-muted)" }}>{formatSize(f.fileSize)}</span>}
              </td>
              <td style={td}>
                <Link href={taskHref(f.projectId, f.taskId)} style={{ color: "var(--text-secondary)", textDecoration: "none" }}>{f.taskTitle}</Link>
              </td>
              <td style={td}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "12px", color: f.projectColor }}>
                  <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: f.projectColor }} />
                  {f.projectName}
                </span>
              </td>
              <td style={{ ...td, color: "var(--text-muted)", whiteSpace: "nowrap" }}>{format(parseISO(f.createdAt), "MMM d, yyyy")}</td>
              <td style={{ ...td, textAlign: "right" }}>
                <a href={f.url} download={f.filename} target="_blank" rel="noopener noreferrer" style={{ fontSize: "12px", color: "var(--accent)", textDecoration: "none", padding: "3px 8px", border: "1px solid var(--border)", borderRadius: "5px", whiteSpace: "nowrap" }}>
                  Download
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {truncated && <div style={{ padding: "12px", fontSize: "12px", color: "var(--text-muted)" }}>Showing the 500 most recent files.</div>}
    </div>
  );
}
