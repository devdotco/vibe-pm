import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { and, asc, eq, gte, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { projectMembers, projects, taskAssignees, tasks, users } from '@/lib/db/schema';
import { AssertionError, brighamServiceKey, spendJti, verifyBrighamAssertion } from '@/lib/auth/brigham-assertion';

/**
 * Brigham → Projects: the asking person's tasks, for insights in Brigham.
 *
 * Authenticated by a signed Brigham assertion (aud=pm), never a session. The
 * person is `act` resolved to THIS app's account in the assertion's org
 * (`sub`) by email; no account there, no data. They see what Projects shows
 * them: tasks assigned to them, plus — for scope "team" — tasks in projects
 * they are a member of. Nothing in the body can widen that.
 */

const PATH = '/api/brigham/tasks';
const PM_URL = (process.env.NEXT_PUBLIC_APP_URL ?? 'https://app.erp.io/pm').replace(/\/$/, '');

const Body = z.object({
  /** mine = assigned to me; team = every task in projects I belong to. */
  scope: z.enum(['mine', 'team']).default('mine'),
  filter: z.enum(['open', 'overdue', 'due_today', 'due_this_week', 'blocked', 'completed_recent']).default('open'),
  /** Part of a project name; '' = all. */
  project: z.string().max(100).default(''),
  limit: z.number().int().min(1).max(200).default(50),
  timezone: z.string().max(64).default('America/Chicago'),
});

function today(tz: string): string {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()); }
  catch { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date()); }
}
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export async function POST(req: NextRequest) {
  const raw = await req.text();
  const auth = req.headers.get('authorization') ?? '';
  const token = auth.startsWith('ErpService ') ? auth.slice('ErpService '.length).trim() : '';
  if (!token) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });

  let v;
  try {
    v = await verifyBrighamAssertion(token, { method: 'POST', path: PATH, body: raw }, await brighamServiceKey());
  } catch (err) {
    if (!(err instanceof AssertionError)) console.error('[brigham tasks] verify failed:', (err as Error).message);
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }
  if (!spendJti(v.jti, v.expiresAt)) return NextResponse.json({ error: 'replayed' }, { status: 401 });

  let q;
  try { q = Body.parse(JSON.parse(raw || '{}')); } catch { return NextResponse.json({ error: 'invalid body' }, { status: 400 }); }

  const [me] = await db.select({ id: users.id, orgId: users.orgId, name: users.name }).from(users)
    .where(and(eq(users.orgId, v.shellOrgId), sql`lower(${users.email}) = ${v.actor.email}`, eq(users.status, 'active'))).limit(1);
  if (!me) {
    return NextResponse.json({ error: 'no_account', message: 'This person has no Projects account in this organization.' }, { status: 404 });
  }

  const day = today(q.timezone);
  const weekEnd = addDays(day, 7);

  // What this person can see — the same rule as their own Projects screens.
  const assignedToMe = or(
    eq(tasks.assigneeId, me.id),
    inArray(tasks.id, db.select({ id: taskAssignees.taskId }).from(taskAssignees).where(eq(taskAssignees.userId, me.id))),
  );
  const myProjects = db.select({ id: projectMembers.projectId }).from(projectMembers)
    .where(and(eq(projectMembers.userId, me.id), eq(projectMembers.orgId, me.orgId)));
  const visible = q.scope === 'mine' ? assignedToMe : or(assignedToMe, inArray(tasks.projectId, myProjects));
  const base = and(
    eq(tasks.orgId, me.orgId), isNull(tasks.deletedAt), visible, ne(projects.status, 'archived'),
    q.project ? ilike(projects.name, `%${q.project.replace(/[%_\\]/g, (c) => `\\${c}`)}%`) : undefined,
  );

  const isOpen = ne(tasks.status, 'completed');
  const filters = {
    open: isOpen,
    overdue: and(isOpen, sql`${tasks.dueDate} < ${day}`),
    due_today: and(isOpen, eq(tasks.dueDate, day)),
    due_this_week: and(isOpen, sql`${tasks.dueDate} >= ${day}`, sql`${tasks.dueDate} <= ${weekEnd}`),
    blocked: eq(tasks.status, 'blocked'),
    completed_recent: and(eq(tasks.status, 'completed'), gte(tasks.completedAt, new Date(Date.now() - 7 * 86_400_000))),
  } as const;

  const count = (cond: unknown) => sql<number>`count(*) filter (where ${cond})::int`;
  const [summary] = await db.select({
    open: count(filters.open),
    overdue: count(filters.overdue),
    dueToday: count(filters.due_today),
    dueThisWeek: count(filters.due_this_week),
    blocked: count(filters.blocked),
    completedLast7Days: count(filters.completed_recent),
  }).from(tasks).innerJoin(projects, eq(tasks.projectId, projects.id)).where(base);

  const byProject = await db.select({ project: projects.name, open: count(filters.open), overdue: count(filters.overdue) })
    .from(tasks).innerJoin(projects, eq(tasks.projectId, projects.id)).where(and(base, filters.open))
    .groupBy(projects.name).orderBy(sql`2 desc`).limit(25);

  const rows = await db.select({
    id: tasks.id, title: tasks.title, status: tasks.status, priority: tasks.priority, dueDate: tasks.dueDate,
    projectId: tasks.projectId, project: projects.name, assigneeId: tasks.assigneeId,
    completedAt: tasks.completedAt, updatedAt: tasks.updatedAt,
  }).from(tasks).innerJoin(projects, eq(tasks.projectId, projects.id))
    .where(and(base, filters[q.filter]))
    .orderBy(sql`${tasks.dueDate} asc nulls last`, asc(tasks.createdAt)).limit(q.limit);

  // Assignee names: the single assignee plus the multi-assignee table.
  const ids = rows.map((r) => r.id);
  const multi = ids.length
    ? await db.select({ taskId: taskAssignees.taskId, name: users.name }).from(taskAssignees)
      .innerJoin(users, eq(taskAssignees.userId, users.id)).where(inArray(taskAssignees.taskId, ids))
    : [];
  const singleIds = [...new Set(rows.map((r) => r.assigneeId).filter((x): x is string => !!x))];
  const singles = singleIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(and(inArray(users.id, singleIds), eq(users.orgId, me.orgId)))
    : [];
  const nameOf = new Map(singles.map((u) => [u.id, u.name]));

  return NextResponse.json({
    person: me.name, today: day, scope: q.scope, filter: q.filter,
    summary, byProject,
    tasks: rows.map((r) => ({
      title: r.title, project: r.project, status: r.status, priority: r.priority,
      dueDate: r.dueDate, overdue: !!r.dueDate && r.dueDate < day && r.status !== 'completed',
      assignees: [...new Set([...(r.assigneeId && nameOf.get(r.assigneeId) ? [nameOf.get(r.assigneeId)!] : []),
        ...multi.filter((m) => m.taskId === r.id).map((m) => m.name)])],
      lastUpdated: r.updatedAt, url: `${PM_URL}/projects/${r.projectId}`,
    })),
    truncated: rows.length === q.limit,
  });
}
