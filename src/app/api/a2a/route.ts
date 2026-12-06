// A2A endpoint — CiteFlow research over the Agent2Agent protocol v1.0.
//
// JSON-RPC 2.0 at POST /api/a2a. Methods: SendMessage (message/send),
// GetTask (tasks/get), CancelTask (tasks/cancel), ListTasks (tasks/list).
// The v0.3 method names are accepted as aliases. Streaming
// (message/stream), push notifications and the extended card are NOT
// supported in v1 and return the spec errors (-32004 / -32003 / -32007).
//
// The agent side runs CiteFlow's research skill: one grounded, cited
// research answer, paid per call. Payment is the same two-step x402
// flow as the hosted MCP tool — the first SendMessage (no payment)
// returns an INPUT_REQUIRED task carrying the x402 challenge; the caller
// pays with any x402 client and sends again with the payment payload in
// a data part (data.x402Payment or data.payment, base64 string). The
// research then starts async (the route's ?async=1 mode); blocking
// SendMessage waits up to ~45s for a terminal state, then returns the
// task working — the caller polls GetTask. Completed answers arrive as a
// task artifact, and the record is anchored on Concordium testnet
// (verifyUrl in the artifact data).
//
// State lives in Supabase (audit_events), never in memory, so this runs
// on Vercel serverless. No auth in v1 (public, like /api/agent/research
// and the verify endpoint). No CORS: A2A clients are server-side.

import { NextRequest, NextResponse } from 'next/server';
import {
  cancelA2ATask,
  listA2ATasksByContext,
  loadA2ATask,
  loadA2ATaskByContext,
  newContextId,
  newTaskId,
  resolveA2ATask,
  saveA2ATask,
  taskToJson,
  updateA2ATask,
  type A2ATaskJson,
  type A2ATaskRow,
} from '@/lib/a2a/tasks';
import {
  fetchResearchChallenge,
  startAsyncResearch,
} from '@/lib/agent/research-client';

export const runtime = 'nodejs';

const BLOCKING_WAIT_MS = 45_000;
const POLL_INTERVAL_MS = 2_000;

type JsonRpcId = string | number | null;

function jsonRpcResult(id: JsonRpcId, result: unknown): NextResponse {
  return NextResponse.json({ jsonrpc: '2.0', id, result });
}

function jsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown
): NextResponse {
  const error: Record<string, unknown> = { code, message };
  if (data !== undefined) error.data = data;
  return NextResponse.json({ jsonrpc: '2.0', id, error });
}

function isTerminalState(state: A2ATaskRow['state']): boolean {
  return (
    state === 'TASK_STATE_COMPLETED' ||
    state === 'TASK_STATE_FAILED' ||
    state === 'TASK_STATE_CANCELED' ||
    state === 'TASK_STATE_REJECTED'
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ParsedMessage {
  text: string;
  payment: string | null;
  taskId: string | null;
  contextId: string | null;
  role: string | null;
}

/** Extract the question, payment payload and routing ids from a v1.0
 *  (kind) or v0.3 (type) A2A message. Payment lives in a data part:
 *  { x402Payment: "<base64>" } or { payment: "<base64>" } — or the data
 *  itself is the base64 string. */
function parseMessage(message: unknown): ParsedMessage | null {
  if (!message || typeof message !== 'object') return null;
  const m = message as Record<string, unknown>;
  const parts = m.parts;
  if (!Array.isArray(parts)) return null;

  const textParts: string[] = [];
  let payment: string | null = null;
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    const p = part as Record<string, unknown>;
    const kind = (p.kind ?? p.type) as string | undefined;
    if (kind === 'text' && typeof p.text === 'string') {
      textParts.push(p.text);
    } else if (kind === 'data') {
      const data = p.data;
      if (typeof data === 'string') {
        payment = data;
      } else if (data && typeof data === 'object') {
        const d = data as Record<string, unknown>;
        const candidate = d.x402Payment ?? d.payment;
        if (typeof candidate === 'string') payment = candidate;
        else if (candidate && typeof candidate === 'object')
          payment = JSON.stringify(candidate);
      }
    }
  }

  return {
    text: textParts.join('\n').trim(),
    payment,
    taskId: typeof m.taskId === 'string' ? m.taskId : null,
    contextId: typeof m.contextId === 'string' ? m.contextId : null,
    role: typeof m.role === 'string' ? m.role : null,
  };
}

function inputRequiredTask(
  row: A2ATaskRow,
  challengeText: string,
  accepts: unknown
): A2ATaskJson {
  const task = taskToJson(row);
  task.status.message = {
    role: 'ROLE_AGENT',
    parts: [
      { kind: 'text', text: challengeText },
      {
        kind: 'data',
        data: { paymentRequired: true, accepts: accepts as Record<string, unknown> },
      },
    ],
  };
  return task;
}

async function handleSendMessage(
  id: JsonRpcId,
  params: Record<string, unknown> | null,
  origin: string,
  returnImmediately: boolean
): Promise<NextResponse> {
  if (!params || typeof params !== 'object') {
    return jsonRpcError(id, -32602, 'Invalid params: SendMessage requires a message object.');
  }
  const config = params.configuration as Record<string, unknown> | undefined;
  if (config && config.taskPushNotificationConfig) {
    return jsonRpcError(id, -32003, 'Push notifications are not supported.');
  }

  const parsed = parseMessage(params.message);
  if (!parsed) {
    return jsonRpcError(id, -32602, 'Invalid params: message with a parts array is required.');
  }
  if (parsed.role && parsed.role !== 'ROLE_USER' && parsed.role !== 'user') {
    return jsonRpcError(id, -32602, 'Invalid params: only user messages are accepted.');
  }

  // Resolve the task: explicit taskId wins, then the context's latest
  // non-terminal task, then a fresh task.
  let row: A2ATaskRow | null = null;
  if (parsed.taskId) {
    row = await loadA2ATask(parsed.taskId);
    if (!row) {
      return jsonRpcError(id, -32001, `Task not found: ${parsed.taskId}`);
    }
  } else if (parsed.contextId) {
    row = await loadA2ATaskByContext(parsed.contextId);
  }

  if (row && isTerminalState(row.state)) {
    return jsonRpcError(
      id,
      -32004,
      `Task ${row.taskId} is ${row.state.replace('TASK_STATE_', '').toLowerCase()} and cannot accept new messages. Send a new message to start a fresh task.`
    );
  }

  const query = row?.query || parsed.text;
  if (!query || query.length < 5) {
    return jsonRpcError(
      id,
      -32602,
      'Invalid params: the research question must be at least 5 characters.'
    );
  }

  const contextId = row?.contextId || parsed.contextId || newContextId();
  const taskId = row?.taskId || newTaskId();
  const isNewTask = !row;

  // --- Step 1: no payment yet -> the x402 challenge as an INPUT_REQUIRED task.
  if (!parsed.payment) {
    const challenge = await fetchResearchChallenge(origin, query);
    if (!challenge.ok) {
      return jsonRpcError(id, -32603, `Internal error: ${challenge.error || 'could not fetch the payment requirement.'}`);
    }
    const challengeText =
      'Payment required before research runs. Pay $1.00 USDC (Arc) or 1 CCD (Concordium testnet) with any x402 client, then send this message again with the payment payload in a data part (data.x402Payment, base64 string).';
    if (isNewTask) {
      const newRow: A2ATaskRow = {
        taskId,
        contextId,
        state: 'TASK_STATE_INPUT_REQUIRED',
        query,
        sessionId: null,
        verifyUrl: null,
        transaction: null,
        explorer: null,
        failureReason: null,
        answer: null,
        citationsUsed: null,
        purchasedSources: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const persisted = await saveA2ATask(newRow);
      const task = inputRequiredTask(newRow, challengeText, challenge.accepts);
      if (!persisted) {
        task.metadata = { ...task.metadata, taskPersisted: false };
      }
      return jsonRpcResult(id, { task });
    }
    // Unreachable: isNewTask is false exactly when a row was loaded.
    if (!row) return jsonRpcError(id, -32603, 'Internal error: task row missing.');
    const task = inputRequiredTask(row, challengeText, challenge.accepts);
    return jsonRpcResult(id, { task });
  }

  // --- Step 2: payment supplied -> the research endpoint verifies +
  // settles it and starts the research async.
  const paid = await startAsyncResearch(origin, query, parsed.payment);
  if (!paid.ok) {
    // Payment rejected: the task stays input-required so the caller can
    // retry with a fresh payment payload on the same task.
    const errorText = `Payment was not accepted (${paid.status}). ${JSON.stringify(paid.error)} Pay again with a fresh x402 payment payload.`;
    if (isNewTask) {
      const newRow: A2ATaskRow = {
        taskId,
        contextId,
        state: 'TASK_STATE_INPUT_REQUIRED',
        query,
        sessionId: null,
        verifyUrl: null,
        transaction: null,
        explorer: null,
        failureReason: errorText,
        answer: null,
        citationsUsed: null,
        purchasedSources: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await saveA2ATask(newRow);
      const task = inputRequiredTask(newRow, errorText, null);
      return jsonRpcResult(id, { task });
    }
    // Unreachable: isNewTask is false exactly when a row was loaded.
    if (!row) return jsonRpcError(id, -32603, 'Internal error: task row missing.');
    const task = inputRequiredTask(row, errorText, null);
    return jsonRpcResult(id, { task });
  }

  const workingRow: A2ATaskRow = {
    taskId,
    contextId,
    state: 'TASK_STATE_WORKING',
    query,
    sessionId: paid.started.sessionId,
    verifyUrl: paid.started.verifyUrl,
    transaction: paid.started.transaction ?? null,
    explorer: paid.started.explorer ?? null,
    failureReason: null,
    answer: null,
    citationsUsed: null,
    purchasedSources: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  if (isNewTask) {
    const persisted = await saveA2ATask(workingRow);
    const task = taskToJson(workingRow);
    if (!persisted) task.metadata = { ...task.metadata, taskPersisted: false };
    if (returnImmediately) return jsonRpcResult(id, { task });
    return await waitForTerminal(id, workingRow, task);
  }
  await updateA2ATask(taskId, {
    state: 'TASK_STATE_WORKING',
    sessionId: paid.started.sessionId,
    verifyUrl: paid.started.verifyUrl,
    transaction: paid.started.transaction ?? null,
    explorer: paid.started.explorer ?? null,
  });
  if (returnImmediately) return jsonRpcResult(id, { task: taskToJson(workingRow) });
  return await waitForTerminal(id, workingRow, taskToJson(workingRow));
}

/** Blocking SendMessage waits up to ~45s for a terminal state, then
 *  returns the task working. A caller that set returnImmediately gets
 *  the working task at once. */
async function waitForTerminal(
  id: JsonRpcId,
  row: A2ATaskRow,
  workingTask: A2ATaskJson
): Promise<NextResponse> {
  const deadline = Date.now() + BLOCKING_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    const resolved = await resolveA2ATask(row);
    if (isTerminalState(resolved.status.state)) {
      return jsonRpcResult(id, { task: resolved });
    }
  }
  return jsonRpcResult(id, { task: workingTask });
}

async function handleGetTask(
  id: JsonRpcId,
  params: Record<string, unknown> | null
): Promise<NextResponse> {
  const taskId = params?.id;
  if (typeof taskId !== 'string' || !taskId) {
    return jsonRpcError(id, -32602, 'Invalid params: GetTask requires a task id.');
  }
  const row = await loadA2ATask(taskId);
  if (!row) {
    return jsonRpcError(id, -32001, `Task not found: ${taskId}`);
  }
  const task = await resolveA2ATask(row);
  return jsonRpcResult(id, { task });
}

async function handleCancelTask(
  id: JsonRpcId,
  params: Record<string, unknown> | null
): Promise<NextResponse> {
  const taskId = params?.id;
  if (typeof taskId !== 'string' || !taskId) {
    return jsonRpcError(id, -32602, 'Invalid params: CancelTask requires a task id.');
  }
  const row = await loadA2ATask(taskId);
  if (!row) {
    return jsonRpcError(id, -32001, `Task not found: ${taskId}`);
  }
  if (isTerminalState(row.state)) {
    return jsonRpcError(
      id,
      -32002,
      `Task ${taskId} is ${row.state.replace('TASK_STATE_', '').toLowerCase()} and cannot be canceled.`
    );
  }
  const canceled = await cancelA2ATask(taskId);
  return jsonRpcResult(id, { task: taskToJson(canceled || row) });
}

async function handleListTasks(
  id: JsonRpcId,
  params: Record<string, unknown> | null
): Promise<NextResponse> {
  const contextId = params?.contextId;
  if (typeof contextId !== 'string' || !contextId) {
    return jsonRpcError(id, -32602, 'Invalid params: ListTasks requires a contextId.');
  }
  if (params?.pageToken !== undefined) {
    return jsonRpcError(id, -32602, 'Invalid params: pageToken is not supported in v1.');
  }
  const pageSizeRaw = params?.pageSize;
  const pageSize =
    typeof pageSizeRaw === 'number' && Number.isFinite(pageSizeRaw)
      ? Math.max(1, Math.min(50, Math.floor(pageSizeRaw)))
      : 10;
  const rows = await listA2ATasksByContext(contextId, pageSize);
  const tasks: A2ATaskJson[] = [];
  for (const row of rows) {
    tasks.push(await resolveA2ATask(row));
  }
  return jsonRpcResult(id, { tasks, totalSize: tasks.length, pageSize });
}

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonRpcError(null, -32700, 'Parse error: request body must be valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonRpcError(null, -32600, 'Invalid Request: expected a single JSON-RPC 2.0 object.');
  }
  const req = body as Record<string, unknown>;
  const rpcId: JsonRpcId =
    typeof req.id === 'string' || typeof req.id === 'number' ? req.id : null;
  if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
    return jsonRpcError(rpcId, -32600, 'Invalid Request: jsonrpc "2.0" and a method string are required.');
  }
  const params =
    req.params && typeof req.params === 'object' && !Array.isArray(req.params)
      ? (req.params as Record<string, unknown>)
      : null;
  const origin = request.nextUrl.origin;

  switch (req.method) {
    case 'SendMessage':
    case 'message/send': {
      const returnImmediately =
        (params?.configuration as Record<string, unknown> | undefined)
          ?.returnImmediately === true;
      return await handleSendMessage(rpcId, params, origin, returnImmediately);
    }
    case 'GetTask':
    case 'tasks/get':
      return await handleGetTask(rpcId, params);
    case 'CancelTask':
    case 'tasks/cancel':
      return await handleCancelTask(rpcId, params);
    case 'ListTasks':
    case 'tasks/list':
      return await handleListTasks(rpcId, params);
    case 'SendStreamingMessage':
    case 'message/stream':
    case 'SubscribeToTask':
    case 'tasks/resubscribe':
      return jsonRpcError(
        rpcId,
        -32004,
        'Streaming and push notifications are not supported in v1. Poll GetTask for updates.'
      );
    case 'GetExtendedAgentCard':
    case 'agent/getAuthenticatedExtendedCard':
      return jsonRpcError(rpcId, -32007, 'No extended agent card is configured.');
    default:
      return jsonRpcError(rpcId, -32601, `Method not found: ${req.method}`);
  }
}

export async function GET() {
  return NextResponse.json(
    {
      error: 'Method not allowed',
      message:
        'This is a JSON-RPC 2.0 A2A endpoint. Send A2A requests as POST with Content-Type: application/json.',
    },
    { status: 405 }
  );
}
