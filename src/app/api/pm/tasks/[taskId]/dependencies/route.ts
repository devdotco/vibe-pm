import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { taskDependencies, tasks, projects } from '@/lib/db/schema';
import { requireUser } from '@/lib/auth/session';
import { requireTaskWriteForTask } from '@/lib/pm/access';
import { eq, and, isNull } from 'drizzle-orm';

const DEP_TYPES = ['finish_to_start', 'start_to_start', 'finish_to_finish', 'start_to_finish'];

/** Dependencies with what the panel shows: the other task's title, status and project. */
async function enriched(orgId: string, where: ReturnType<typeof and>) {
  return db.select({
    id: taskDependencies.id,
    taskId: taskDependencies.taskId,
    dependsOnTaskId: taskDependencies.dependsOnTaskId,
    type: taskDependencies.type,
    title: tasks.title,
    status: tasks.status,
    dueDate: tasks.dueDate,
    projectId: tasks.projectId,
    projectName: projects.name,
  })
    .from(taskDependencies)
    .leftJoin(tasks, and(eq(tasks.id, taskDependencies.dependsOnTaskId), eq(tasks.orgId, orgId), isNull(tasks.deletedAt)))
    .leftJoin(projects, and(eq(projects.id, tasks.projectId), eq(projects.orgId, orgId)))
    .where(where);
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const denied = await requireTaskWriteForTask(user, taskId);
  if (denied) return denied;
  const { dependsOnTaskId, type } = (await req.json().catch(() => ({}))) as { dependsOnTaskId?: string; type?: string };
  // Neither id was checked against the org before — a dependency row could
  // be created against a foreign task (either end) while carrying this org.
  const [task] = await db.select({ id: tasks.id }).from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt))).limit(1);
  if (!task) return NextResponse.json({ error: 'Task not found' }, { status: 404 });
  if (!dependsOnTaskId || typeof dependsOnTaskId !== 'string') return NextResponse.json({ error: 'dependsOnTaskId required' }, { status: 400 });
  if (dependsOnTaskId === taskId) return NextResponse.json({ error: 'A task cannot depend on itself' }, { status: 400 });
  if (type !== undefined && !DEP_TYPES.includes(type)) return NextResponse.json({ error: 'Invalid dependency type' }, { status: 400 });
  const [dependsOn] = await db.select({ id: tasks.id }).from(tasks)
    .where(and(eq(tasks.id, dependsOnTaskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt))).limit(1);
  if (!dependsOn) return NextResponse.json({ error: 'dependsOnTaskId not found' }, { status: 400 });
  // The reverse edge would make the two tasks wait on each other forever.
  const [reverse] = await db.select({ id: taskDependencies.id }).from(taskDependencies)
    .where(and(eq(taskDependencies.taskId, dependsOnTaskId), eq(taskDependencies.dependsOnTaskId, taskId), eq(taskDependencies.orgId, user.orgId))).limit(1);
  if (reverse) return NextResponse.json({ error: 'That task already depends on this one' }, { status: 400 });
  const [dep] = await db.insert(taskDependencies).values({
    taskId, dependsOnTaskId, orgId: user.orgId, type: type ?? 'finish_to_start',
  }).onConflictDoNothing().returning();
  const [full] = await enriched(user.orgId, and(
    eq(taskDependencies.taskId, taskId), eq(taskDependencies.dependsOnTaskId, dependsOnTaskId), eq(taskDependencies.orgId, user.orgId),
  ));
  return NextResponse.json({ dependency: full ?? dep }, { status: dep ? 201 : 200 });
}

/*
 * The panel has asked for this on every open, and there was no GET — so the
 * request 405'd, its .json() threw, and a task's existing dependencies never
 * showed. Scoped like POST: the task must be this org's.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ taskId: string }> }) {
  const user = await requireUser();
  const { taskId } = await params;
  const [task] = await db.select({ id: tasks.id }).from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt))).limit(1);
  if (!task) return NextResponse.json({ error: 'Task not found' }, { status: 404 });
  const dependencies = await enriched(user.orgId, and(eq(taskDependencies.taskId, taskId), eq(taskDependencies.orgId, user.orgId)));
  // The other direction: tasks waiting on this one ("Blocks …" in the panel).
  const blocking = await db.select({
    id: taskDependencies.id,
    taskId: taskDependencies.taskId,
    dependsOnTaskId: taskDependencies.dependsOnTaskId,
    type: taskDependencies.type,
    title: tasks.title,
    status: tasks.status,
    dueDate: tasks.dueDate,
    projectId: tasks.projectId,
    projectName: projects.name,
  })
    .from(taskDependencies)
    .innerJoin(tasks, and(eq(tasks.id, taskDependencies.taskId), eq(tasks.orgId, user.orgId), isNull(tasks.deletedAt)))
    .leftJoin(projects, and(eq(projects.id, tasks.projectId), eq(projects.orgId, user.orgId)))
    .where(and(eq(taskDependencies.dependsOnTaskId, taskId), eq(taskDependencies.orgId, user.orgId)));
  return NextResponse.json({ dependencies, blocking });
}
