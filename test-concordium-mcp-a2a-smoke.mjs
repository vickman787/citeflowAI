// Concordium MCP + A2A smoke test — no live payment, no funds, no chain call.
//
// Boots `next start` and exercises the hosted transports:
//   MCP (POST /api/mcp):
//     1. initialize                 -> 200, protocolVersion + serverInfo citeflow-research
//     2. tools/list                 -> 200, citeflow_research + citeflow_research_status
//     3. tools/call citeflow_research {query} (no payment)
//                                      -> 200, paymentRequired, accepts listed
//     4. tools/call citeflow_research {query, payment: garbage}
//                                      -> 200, isError, payment not accepted
//     5. tools/call citeflow_research_status {sessionId: zero UUID}
//                                      -> 200, isError (no session store in smoke env)
//     6. GET /api/mcp               -> 405
//   A2A (POST /api/a2a, JSON-RPC 2.0):
//     7. SendMessage, no payment    -> 200, TASK_STATE_INPUT_REQUIRED + x402 challenge
//     8. message/send (v0.3 alias), no payment -> 200, INPUT_REQUIRED
//     9. SendMessage, garbage payment -> 200, task stays INPUT_REQUIRED (retryable)
//    10. SendMessage, query too short -> -32602
//    11. SendMessage, message without parts -> -32602
//    12. GetTask, unknown id        -> -32001
//    13. CancelTask, unknown id     -> -32001
//    14. ListTasks, fresh context   -> 200, empty task list
//    15. SendStreamingMessage       -> -32004 (not supported in v1)
//    16. Unknown method            -> -32601
//    17. Malformed JSON body        -> -32700
//    18. GET /api/a2a               -> 405
//
// The positive path (a real 1 CCD payment settles, research completes,
// GetTask returns a completed task with an artifact) needs a funded payer
// account and the facilitator key — not run here.
//
// Run after `npm run build`:  node test-concordium-mcp-a2a-smoke.mjs
// Exit code 0 = all assertions passed, 1 = any failure.

import { spawn } from 'node:child_process';

const PORT = 31200 + (process.pid % 900); // per-run port: never collide with a stale server
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`  PASS ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Same Supabase stub as the x402 smoke test: the app's proxy creates a
// Supabase client on every request and calls auth.getUser(), so the server
// 500s without Supabase env. The 402 challenge path never touches the
// database, so dummy keys are enough here; A2A task persistence degrades
// honestly (taskPersisted: false) instead of crashing.
const SUPABASE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://aquuuecsfktzwdxhiilz.supabase.co',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'smoke-test-dummy-key',
  SUPABASE_SERVICE_ROLE_KEY: 'smoke-test-dummy-key',
};

async function startServer(extraEnv) {
  const server = spawn('npx', ['next', 'start', '-p', String(PORT)], {
    cwd: process.cwd(),
    env: { ...process.env, ...SUPABASE_ENV, ...extraEnv, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const deadline = Date.now() + 60_000;
  try {
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${BASE}/api/agent/research?q=what+is+concordium`);
        if (res.status === 402) return server;
      } catch {}
      if (server.exitCode !== null) throw new Error(`next start exited early with ${server.exitCode}`);
      await sleep(1000);
    }
    throw new Error('next start did not become ready in 60s');
  } catch (e) {
    await stopServer(server);
    throw e;
  }
}

async function stopServer(server) {
  if (!server || server.exitCode !== null) return;
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    server.kill('SIGTERM');
  }
  await sleep(1500);
  if (server.exitCode === null) {
    try {
      process.kill(-server.pid, 'SIGKILL');
    } catch {
      server.kill('SIGKILL');
    }
  }
}

async function mcpCall(body) {
  // The Streamable HTTP transport REQUIRES the client to accept both
  // application/json and text/event-stream (Accept with JSON only gets
  // a 406). With both accepted the server may answer with plain JSON
  // or with an SSE stream — parse whichever comes back.
  try {
    const res = await fetch(`${BASE}/api/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const contentType = res.headers.get('content-type') || '';
    let json = null;
    if (contentType.includes('text/event-stream')) {
      const text = await res.text();
      const dataLines = text
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .filter(Boolean);
      const last = dataLines[dataLines.length - 1];
      json = last ? JSON.parse(last) : null;
    } else {
      json = await res.json().catch(() => null);
    }
    return { status: res.status, json };
  } catch (err) {
    return { status: 0, json: null, error: err?.message || String(err) };
  }
}

async function a2aCall(body, raw = false) {
  try {
    const res = await fetch(`${BASE}/api/a2a`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: raw ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  } catch (err) {
    return { status: 0, json: null, error: err?.message || String(err) };
  }
}

const QUERY = 'What is the Concordium Agent Registry and how does it verify agents?';

async function main() {
  const server = await startServer({});
  try {
    // --- MCP ---
    const init = await mcpCall({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'smoke-test', version: '1.0.0' },
      },
    });
    check(
      'MCP initialize returns protocolVersion + citeflow-research serverInfo',
      init.status === 200 &&
        typeof init.json?.result?.protocolVersion === 'string' &&
        init.json.result.serverInfo?.name === 'citeflow-research',
      `status=${init.status} body=${JSON.stringify(init.json)?.slice(0, 300)}`
    );

    const tools = await mcpCall({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const toolNames = (tools.json?.result?.tools || []).map((t) => t.name);
    check(
      'MCP tools/list exposes citeflow_research + citeflow_research_status',
      tools.status === 200 &&
        toolNames.includes('citeflow_research') &&
        toolNames.includes('citeflow_research_status'),
      `status=${tools.status} tools=${JSON.stringify(toolNames)}`
    );

    const challenge = await mcpCall({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'citeflow_research', arguments: { query: QUERY } },
    });
    const challengeResult = challenge.json?.result;
    check(
      'MCP citeflow_research without payment returns the x402 challenge',
      challenge.status === 200 &&
        challengeResult?.structuredContent?.paymentRequired === true &&
        Array.isArray(challengeResult?.structuredContent?.accepts) &&
        challengeResult.structuredContent.accepts.length >= 1 &&
        typeof challengeResult.content?.[0]?.text === 'string' &&
        challengeResult.content[0].text.includes('Payment required'),
      `status=${challenge.status} body=${JSON.stringify(challenge.json)?.slice(0, 300)}`
    );

    const garbagePaid = await mcpCall({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'citeflow_research',
        arguments: { query: QUERY, payment: Buffer.from('garbage').toString('base64') },
      },
    });
    check(
      'MCP citeflow_research with garbage payment is an error, not a crash',
      garbagePaid.status === 200 &&
        garbagePaid.json?.result?.isError === true &&
        JSON.stringify(garbagePaid.json?.result?.content || '').includes('not accepted'),
      `status=${garbagePaid.status} body=${JSON.stringify(garbagePaid.json)?.slice(0, 300)}`
    );

    const status = await mcpCall({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'citeflow_research_status',
        arguments: { sessionId: '00000000-0000-0000-0000-000000000000' },
      },
    });
    check(
      'MCP citeflow_research_status for an unknown session is an error',
      status.status === 200 && status.json?.result?.isError === true,
      `status=${status.status} body=${JSON.stringify(status.json)?.slice(0, 300)}`
    );

    const mcpGet = await fetch(`${BASE}/api/mcp`);
    check('MCP GET returns 405', mcpGet.status === 405, `status=${mcpGet.status}`);

    // --- A2A ---
    const send = await a2aCall({
      jsonrpc: '2.0',
      id: 'a2a-1',
      method: 'SendMessage',
      params: {
        message: {
          role: 'ROLE_USER',
          parts: [{ kind: 'text', text: QUERY }],
        },
      },
    });
    const task = send.json?.result?.task;
    const challengePart = (task?.status?.message?.parts || []).find(
      (p) => p.kind === 'data' && p.data?.paymentRequired === true
    );
    check(
      'A2A SendMessage without payment returns INPUT_REQUIRED + x402 challenge',
      send.status === 200 &&
        task?.status?.state === 'TASK_STATE_INPUT_REQUIRED' &&
        Array.isArray(challengePart?.data?.accepts) &&
        challengePart.data.accepts.length >= 1 &&
        typeof task?.id === 'string' &&
        typeof task?.contextId === 'string',
      `status=${send.status} body=${JSON.stringify(send.json)?.slice(0, 400)}`
    );

    const sendV03 = await a2aCall({
      jsonrpc: '2.0',
      id: 'a2a-2',
      method: 'message/send',
      params: {
        message: {
          role: 'user',
          parts: [{ type: 'text', text: QUERY }],
        },
      },
    });
    check(
      'A2A message/send (v0.3 alias) returns INPUT_REQUIRED',
      sendV03.status === 200 &&
        sendV03.json?.result?.task?.status?.state === 'TASK_STATE_INPUT_REQUIRED',
      `status=${sendV03.status} body=${JSON.stringify(sendV03.json)?.slice(0, 300)}`
    );

    const sendGarbage = await a2aCall({
      jsonrpc: '2.0',
      id: 'a2a-3',
      method: 'SendMessage',
      params: {
        message: {
          role: 'ROLE_USER',
          parts: [
            { kind: 'text', text: QUERY },
            { kind: 'data', data: { x402Payment: Buffer.from('garbage').toString('base64') } },
          ],
        },
      },
    });
    const garbageTask = sendGarbage.json?.result?.task;
    check(
      'A2A SendMessage with garbage payment keeps the task INPUT_REQUIRED (retryable)',
      sendGarbage.status === 200 &&
        garbageTask?.status?.state === 'TASK_STATE_INPUT_REQUIRED' &&
        JSON.stringify(garbageTask?.status?.message?.parts || '').includes('not accepted'),
      `status=${sendGarbage.status} body=${JSON.stringify(sendGarbage.json)?.slice(0, 400)}`
    );

    const shortQuery = await a2aCall({
      jsonrpc: '2.0',
      id: 'a2a-4',
      method: 'SendMessage',
      params: { message: { role: 'ROLE_USER', parts: [{ kind: 'text', text: 'hi' }] } },
    });
    check(
      'A2A SendMessage with a too-short query returns -32602',
      shortQuery.json?.error?.code === -32602,
      `body=${JSON.stringify(shortQuery.json)?.slice(0, 200)}`
    );

    const noParts = await a2aCall({
      jsonrpc: '2.0',
      id: 'a2a-5',
      method: 'SendMessage',
      params: { message: { role: 'ROLE_USER' } },
    });
    check(
      'A2A SendMessage without parts returns -32602',
      noParts.json?.error?.code === -32602,
      `body=${JSON.stringify(noParts.json)?.slice(0, 200)}`
    );

    const getTask = await a2aCall({
      jsonrpc: '2.0',
      id: 'a2a-6',
      method: 'GetTask',
      params: { id: '00000000-0000-0000-0000-000000000000' },
    });
    check(
      'A2A GetTask for an unknown task returns -32001',
      getTask.json?.error?.code === -32001,
      `body=${JSON.stringify(getTask.json)?.slice(0, 200)}`
    );

    const cancelTask = await a2aCall({
      jsonrpc: '2.0',
      id: 'a2a-7',
      method: 'CancelTask',
      params: { id: '00000000-0000-0000-0000-000000000000' },
    });
    check(
      'A2A CancelTask for an unknown task returns -32001',
      cancelTask.json?.error?.code === -32001,
      `body=${JSON.stringify(cancelTask.json)?.slice(0, 200)}`
    );

    const listTasks = await a2aCall({
      jsonrpc: '2.0',
      id: 'a2a-8',
      method: 'ListTasks',
      params: { contextId: 'smoke-test-context', pageSize: 10 },
    });
    check(
      'A2A ListTasks for a fresh context returns an empty task list',
      listTasks.status === 200 &&
        Array.isArray(listTasks.json?.result?.tasks) &&
        listTasks.json.result.tasks.length === 0 &&
        listTasks.json.result.totalSize === 0,
      `status=${listTasks.status} body=${JSON.stringify(listTasks.json)?.slice(0, 300)}`
    );

    const stream = await a2aCall({
      jsonrpc: '2.0',
      id: 'a2a-9',
      method: 'SendStreamingMessage',
      params: { message: { role: 'ROLE_USER', parts: [{ kind: 'text', text: QUERY }] } },
    });
    check(
      'A2A SendStreamingMessage returns -32004 (not supported in v1)',
      stream.json?.error?.code === -32004,
      `body=${JSON.stringify(stream.json)?.slice(0, 200)}`
    );

    const unknown = await a2aCall({
      jsonrpc: '2.0',
      id: 'a2a-10',
      method: 'DoSomethingElse',
      params: {},
    });
    check(
      'A2A unknown method returns -32601',
      unknown.json?.error?.code === -32601,
      `body=${JSON.stringify(unknown.json)?.slice(0, 200)}`
    );

    const malformed = await a2aCall('{not json', true);
    check(
      'A2A malformed JSON body returns -32700',
      malformed.json?.error?.code === -32700,
      `body=${JSON.stringify(malformed.json)?.slice(0, 200)}`
    );

    const a2aGet = await fetch(`${BASE}/api/a2a`);
    check('A2A GET returns 405', a2aGet.status === 405, `status=${a2aGet.status}`);
  } finally {
    await stopServer(server);
  }

  console.log(`\nMCP + A2A smoke: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
