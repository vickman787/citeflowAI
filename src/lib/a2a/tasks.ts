// A2A task storage + resolution for CiteFlow (A2A v1.0).
//
// Tasks live in `audit_events` (event_type 'agent_a2a_task') — the
// codebase's established durable log (the replay guards use it). One row
// per task; status transitions update the row's details. No new table, no
// new migration in v1; a dedicated `a2a_tasks` table is the follow-up if
// A2A volume grows.
//
// A task's research lives in `research_sessions` (the same row the
// research route creates). A working task is resolved against its session
// on every read, so GetTask always reflects the latest state.

import { randomUUID } from 'node:crypto';
import { createAdminClient } from '@/utils/supabase/admin';
import {
  getResearchSessionStatus,
  type ResearchSessionStatusResult,
} from '@/lib/agent/research-status';

export const A2A_TASK_EVENT_TYPE = 'agent_a2a_task';

export type A2ATaskState =
  | 'TASK_STATE_SUBMITTED'
  | 'TASK_STATE_WORKING'
  | 'TASK_STATE_INPUT_REQUIRED'
  | 'TASK_STATE_COMPLETED'
  | 'TASK_STATE_FAILED'
  | 'TASK_STATE_CANCELED'
  | 'TASK_STATE_REJECTED';

export interface A2ATaskRow {
  taskId: string;
  contextId: string;
  state: A2ATaskState;
  query: string;
  sessionId: string | null;
  verifyUrl: string | null;
  transaction: string | null;
  explorer: string | null;
  failureReason: string | null;
  answer: string | null;
  citationsUsed: unknown;
  purchasedSources: unknown;
  createdAt: string;
  updatedAt: string;
}

export type A2APart =
  | { kind: 'text'; text: string }
  | { kind: 'data'; data: Record<string, unknown> };

export interface A2ATaskJson {
  id: string;
  contextId: string;
  status: {
    state: A2ATaskState;
    message?: { role: 'ROLE_AGENT'; parts: A2APart[] };
    timestamp: string;
  };
  artifacts?: {
    artifactId: string;
    name: string;
    description?: string;
    parts: A2APart[];
  }[];
  metadata?: Record<string, unknown>;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function newTaskId(): string {
  return randomUUID();
}

export function newContextId(): string {
  return randomUUID();
}

function rowToDetails(row: A2ATaskRow): Record<string, unknown> {
  return {
    taskId: row.taskId,
    contextId: row.contextId,
    state: row.state,
    query: row.query,
    sessionId: row.sessionId,
    verifyUrl: row.verifyUrl,
    transaction: row.transaction,
    explorer: row.explorer,
    failureReason: row.failureReason,
    answer: row.answer,
    citationsUsed: row.citationsUsed,
    purchasedSources: row.purchasedSources,
    updatedAt: row.updatedAt,
  };
}

function detailsToRow(
  details: Record<string, unknown>,
  createdAt: string
): A2ATaskRow | null {
  if (typeof details.taskId !== 'string' || typeof details.contextId !== 'string') {
    return null;
  }
  return {
    taskId: details.taskId,
    contextId: details.contextId,
    state: (typeof details.state === 'string'
      ? details.state
      : 'TASK_STATE_SUBMITTED') as A2ATaskState,
    query: typeof details.query === 'string' ? details.query : '',
    sessionId: typeof details.sessionId === 'string' ? details.sessionId : null,
    verifyUrl: typeof details.verifyUrl === 'string' ? details.verifyUrl : null,
    transaction: typeof details.transaction === 'string' ? details.transaction : null,
    explorer: typeof details.explorer === 'string' ? details.explorer : null,
    failureReason:
      typeof details.failureReason === 'string' ? details.failureReason : null,
    answer: typeof details.answer === 'string' ? details.answer : null,
    citationsUsed: details.citationsUsed,
    purchasedSources: details.purchasedSources,
    createdAt,
    updatedAt:
      typeof details.updatedAt === 'string' ? details.updatedAt : createdAt,
  };
}

/** Persist a task row. Returns false (never throws) when Supabase is
 *  unreachable — the caller decides how to degrade (the send still
 *  returns its task; a later GetTask for that id will report not found). */
export async function saveA2ATask(row: A2ATaskRow): Promise<boolean> {
  try {
    const supabase = createAdminClient();
    const { error } = await supabase.from('audit_events').insert({
      event_type: A2A_TASK_EVENT_TYPE,
      details: rowToDetails(row),
    });
    if (error) {
      console.error('Failed to persist A2A task:', error.message);
      return false;
    }
    return true;
  } catch (err: unknown) {
    console.error('Failed to persist A2A task:', (err as Error)?.message || err);
    return false;
  }
}

/** Update a task row's stored details (status transitions). Returns false
 *  when the row cannot be found or Supabase is unreachable. */
export async function updateA2ATask(
  taskId: string,
  patch: Partial<A2ATaskRow>
): Promise<boolean> {
  try {
    const supabase = createAdminClient();
    const { data: rows } = await supabase
      .from('audit_events')
      .select('id, details, created_at')
      .eq('event_type', A2A_TASK_EVENT_TYPE)
      .eq('details->>taskId', taskId)
      .order('created_at', { ascending: false })
      .limit(1);
    const existing = rows?.[0] as
      | { id: string; details: Record<string, unknown>; created_at: string }
      | undefined;
    if (!existing) return false;
    const row = detailsToRow(existing.details, existing.created_at);
    if (!row) return false;
    const updated: A2ATaskRow = {
      ...row,
      ...patch,
      taskId: row.taskId,
      contextId: row.contextId,
      updatedAt: nowIso(),
    };
    const { error } = await supabase
      .from('audit_events')
      .update({ details: rowToDetails(updated) })
      .eq('id', existing.id);
    if (error) {
      console.error('Failed to update A2A task:', error.message);
      return false;
    }
    return true;
  } catch (err: unknown) {
    console.error('Failed to update A2A task:', (err as Error)?.message || err);
    return false;
  }
}

export async function loadA2ATask(taskId: string): Promise<A2ATaskRow | null> {
  try {
    const supabase = createAdminClient();
    const { data: rows } = await supabase
      .from('audit_events')
      .select('details, created_at')
      .eq('event_type', A2A_TASK_EVENT_TYPE)
      .eq('details->>taskId', taskId)
      .order('created_at', { ascending: false })
      .limit(1);
    const found = rows?.[0] as
      | { details: Record<string, unknown>; created_at: string }
      | undefined;
    if (!found) return null;
    return detailsToRow(found.details, found.created_at);
  } catch (err: unknown) {
    console.error('Failed to load A2A task:', (err as Error)?.message || err);
    return null;
  }
}

/** Latest non-terminal task for a context (for multi-turn continuations).
 *  Returns null when there is none. */
export async function loadA2ATaskByContext(
  contextId: string
): Promise<A2ATaskRow | null> {
  try {
    const supabase = createAdminClient();
    const { data: rows } = await supabase
      .from('audit_events')
      .select('details, created_at')
      .eq('event_type', A2A_TASK_EVENT_TYPE)
      .eq('details->>contextId', contextId)
      .order('created_at', { ascending: false })
      .limit(10);
    for (const found of rows || []) {
      const row = detailsToRow(
        (found as { details: Record<string, unknown> }).details,
        (found as { created_at: string }).created_at
      );
      if (!row) continue;
      if (
        row.state === 'TASK_STATE_INPUT_REQUIRED' ||
        row.state === 'TASK_STATE_WORKING' ||
        row.state === 'TASK_STATE_SUBMITTED'
      ) {
        return row;
      }
    }
    return null;
  } catch (err: unknown) {
    console.error('Failed to load A2A task by context:', (err as Error)?.message || err);
    return null;
  }
}

/** All tasks for a context, newest first (ListTasks). */
export async function listA2ATasksByContext(
  contextId: string,
  pageSize: number
): Promise<A2ATaskRow[]> {
  try {
    const supabase = createAdminClient();
    const { data: rows } = await supabase
      .from('audit_events')
      .select('details, created_at')
      .eq('event_type', A2A_TASK_EVENT_TYPE)
      .eq('details->>contextId', contextId)
      .order('created_at', { ascending: false })
      .limit(Math.max(1, Math.min(50, pageSize)));
    const out: A2ATaskRow[] = [];
    for (const found of rows || []) {
      const row = detailsToRow(
        (found as { details: Record<string, unknown> }).details,
        (found as { created_at: string }).created_at
      );
      if (row) out.push(row);
    }
    return out;
  } catch (err: unknown) {
    console.error('Failed to list A2A tasks:', (err as Error)?.message || err);
    return [];
  }
}

/** Mark a task canceled (and its research session, so the background
 *  completion guard discards the output). Returns false when the task is
 *  already terminal or cannot be found. */
export async function cancelA2ATask(taskId: string): Promise<A2ATaskRow | null> {
  const row = await loadA2ATask(taskId);
  if (!row) return null;
  if (
    row.state === 'TASK_STATE_COMPLETED' ||
    row.state === 'TASK_STATE_FAILED' ||
    row.state === 'TASK_STATE_CANCELED' ||
    row.state === 'TASK_STATE_REJECTED'
  ) {
    return row;
  }
  const canceled: A2ATaskRow = { ...row, state: 'TASK_STATE_CANCELED' };
  await updateA2ATask(taskId, { state: 'TASK_STATE_CANCELED' });
  if (row.sessionId) {
    try {
      const supabase = createAdminClient();
      await supabase
        .from('research_sessions')
        .update({ status: 'cancelled' })
        .eq('id', row.sessionId)
        .in('status', ['active', 'funding_pending']);
    } catch (err: unknown) {
      console.error('Failed to cancel research session:', (err as Error)?.message || err);
    }
  }
  return canceled;
}

function artifactFromSession(
  session: ResearchSessionStatusResult
): A2ATaskJson['artifacts'] {
  const sources = (session.purchasedSources as { title?: string; url?: string }[] | undefined) || [];
  const citationSummary = sources.map((s) => `- ${s.title || ''} (${s.url || ''})`).join('\n');
  const answerText = session.answer || '';
  const text = citationSummary
    ? `${answerText}\n\nSources cited (paid automatically):\n${citationSummary}`
    : answerText;
  return [
    {
      artifactId: `artifact-${session.sessionId}`,
      name: 'CiteFlow research answer',
      description: 'Grounded answer with paid citations. The record is anchored on Concordium testnet.',
      parts: [
        { kind: 'text' as const, text },
        {
          kind: 'data' as const,
          data: {
            sessionId: session.sessionId,
            citationsUsed: session.citationsUsed ?? null,
            purchasedSources: session.purchasedSources ?? null,
            refunded: session.refunded ?? false,
            verifyUrl: session.verifyUrl ?? null,
            explorerUrl: session.explorerUrl ?? null,
          },
        },
      ],
    },
  ];
}

/** Serialize a stored row to the A2A v1.0 Task shape. */
export function taskToJson(row: A2ATaskRow): A2ATaskJson {
  const task: A2ATaskJson = {
    id: row.taskId,
    contextId: row.contextId,
    status: { state: row.state, timestamp: row.updatedAt },
    metadata: {
      researchSessionId: row.sessionId,
      verifyUrl: row.verifyUrl,
    },
  };
  if (row.state === 'TASK_STATE_FAILED' && row.failureReason) {
    task.status.message = {
      role: 'ROLE_AGENT',
      parts: [{ kind: 'text', text: row.failureReason }],
    };
  }
  if (row.state === 'TASK_STATE_COMPLETED' && row.answer) {
    task.artifacts = artifactFromSession({
      status: 'completed',
      sessionId: row.sessionId || row.taskId,
      answer: row.answer,
      citationsUsed: row.citationsUsed,
      purchasedSources: row.purchasedSources,
      verifyUrl: row.verifyUrl || undefined,
      explorerUrl: row.explorer || undefined,
    });
  }
  return task;
}

/** Resolve a task against its research session: a working task whose
 *  session completed becomes completed (with artifact); a failed session
 *  becomes failed; a cancelled session becomes canceled. The resolved
 *  state is persisted back to the task row. Terminal and input-required
 *  tasks are returned as stored. */
export async function resolveA2ATask(row: A2ATaskRow): Promise<A2ATaskJson> {
  if (
    row.state === 'TASK_STATE_COMPLETED' ||
    row.state === 'TASK_STATE_FAILED' ||
    row.state === 'TASK_STATE_CANCELED' ||
    row.state === 'TASK_STATE_REJECTED' ||
    row.state === 'TASK_STATE_INPUT_REQUIRED' ||
    !row.sessionId
  ) {
    return taskToJson(row);
  }

  let session: ResearchSessionStatusResult;
  try {
    session = await getResearchSessionStatus(row.sessionId);
  } catch (err: unknown) {
    // The session store is down: report the task as working with the
    // failure noted, rather than crashing the poll.
    const task = taskToJson(row);
    task.metadata = {
      ...task.metadata,
      sessionStoreError: (err as Error)?.message || String(err),
    };
    return task;
  }

  if (session.status === 'completed' || session.status === 'refund_pending') {
    const completed: A2ATaskRow = {
      ...row,
      state: 'TASK_STATE_COMPLETED',
      answer: session.answer || row.answer,
      citationsUsed: session.citationsUsed ?? row.citationsUsed,
      purchasedSources: session.purchasedSources ?? row.purchasedSources,
      verifyUrl: session.verifyUrl || row.verifyUrl,
      explorer: session.explorerUrl || row.explorer,
    };
    await updateA2ATask(row.taskId, {
      state: 'TASK_STATE_COMPLETED',
      answer: completed.answer,
      citationsUsed: completed.citationsUsed,
      purchasedSources: completed.purchasedSources,
      verifyUrl: completed.verifyUrl,
      explorer: completed.explorer,
    });
    return taskToJson(completed);
  }
  if (session.status === 'failed') {
    const failed: A2ATaskRow = {
      ...row,
      state: 'TASK_STATE_FAILED',
      failureReason: session.reason || 'Research failed.',
    };
    await updateA2ATask(row.taskId, {
      state: 'TASK_STATE_FAILED',
      failureReason: failed.failureReason,
    });
    return taskToJson(failed);
  }
  if (session.status === 'cancelled') {
    await updateA2ATask(row.taskId, { state: 'TASK_STATE_CANCELED' });
    return taskToJson({ ...row, state: 'TASK_STATE_CANCELED' });
  }
  return taskToJson(row);
}
