import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { tasks, projects, taskAttachments, taskAssignees } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';

/**
 * Attachments on the caller's tasks — the My Tasks "Files" view.
 *
 * "My tasks" means what GET /api/pm/tasks/my means: assigned through the
 * legacy single assignee or the multi-assignee table. Every table is scoped
 * to the caller's org, and deleted tasks are left out. Completed tasks are
 * included: a file doesn't stop mattering when its task is done.
 */
const LIMIT = 500;

export async function GET() {
  const user = await requireUser();

  const assigneeTaskIds = db
    .select({ taskId: taskAssignees.taskId })
    .from(taskAssignees)
    .where(and(eq(taskAssignees.userId, user.id), eq(taskAssignees.orgId, user.orgId)));

  const rows = await db
    .select({
      id: taskAttachments.id,
      filename: taskAttachments.filename,
      fileType: taskAttachments.fileType,
      fileSize: taskAttachments.fileSize,
      url: taskAttachments.url,
      createdAt: taskAttachments.createdAt,
      taskId: tasks.id,
      taskTitle: tasks.title,
      projectId: projects.id,
      projectName: projects.name,
      projectColor: projects.color,
    })
    .from(taskAttachments)
    .innerJoin(tasks, and(eq(tasks.id, taskAttachments.taskId), eq(tasks.orgId, user.orgId)))
    .innerJoin(projects, and(eq(projects.id, tasks.projectId), eq(projects.orgId, user.orgId)))
    .where(and(
      eq(taskAttachments.orgId, user.orgId),
      isNull(tasks.deletedAt),
      or(eq(tasks.assigneeId, user.id), inArray(tasks.id, assigneeTaskIds)),
    ))
    .orderBy(desc(taskAttachments.createdAt))
    .limit(LIMIT + 1);

  return NextResponse.json({
    files: rows.slice(0, LIMIT),
    truncated: rows.length > LIMIT,
  }, { headers: { 'Cache-Control': 'no-store' } });
}
