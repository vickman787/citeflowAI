// Concordium anchoring smoke test — no live anchor, no key, no funds.
//
// Boots `next start` and exercises the verify endpoint + the research 402,
// then checks the pure record/payload functions by compiling
// src/lib/concordium/record.ts with the repo's TypeScript to a temp dir:
//   1. verify with no session     -> 400 JSON (usage).
//   2. verify with malformed id   -> 400 JSON.
//   3. verify with unknown UUID   -> JSON error (404 when Supabase answers,
//      5xx when it does not), no crash, server stays up.
//   4. No-payment research        -> 402, 4 Arc accepts, NO Concordium entry
//      (the 402 challenge is unchanged by the anchoring work).
//   5. Record determinism: same input -> same hash; any field change
//      (citation price, answer) -> a different hash.
//   6. Anchor payload round-trips, is 105 bytes for a UUID + 64-hex hash,
//      and an oversized payload throws.
//   7. getEnergyCost for a 105-byte registerData tx is 568 NRG (the measured
//      cost the design doc quotes).
//
// Run after `npm run build`:  node test-concordium-anchoring-smoke.mjs
// Exit code 0 = all assertions passed, 1 = any failure.
// The positive path (a real anchor lands, verify returns matches: true)
// needs CONCORDIUM_ANCHOR_ACCOUNT + CONCORDIUM_ANCHOR_PRIVATE_KEY —
// see test-concordium-anchor-live.ts (gated, not run here).

import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const PORT = 31200 + (process.pid % 900); // per-run port: never collide with a stale server
const BASE = `http://127.0.0.1:${PORT}`;
const SESSION_ID = '11111111-2222-3333-4444-555555555555';
const RECORD_HASH = 'a'.repeat(64);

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

// Same note as the x402 smoke test: the app's middleware creates a Supabase
// client on every request, so the server needs Supabase env to answer at all.
// Dummy keys against the real project URL are enough: auth.getUser() just
// returns an auth error and the request proceeds. No secrets are involved.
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
    detached: true, // own process group so stopServer kills the whole tree
  });
  const deadline = Date.now() + 60_000;
  try {
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${BASE}/api/agent/research/verify`);
        if (res.status === 400) return server; // verify endpoint is up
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

function sampleInput() {
  return {
    session: {
      id: SESSION_ID,
      query: 'What is Concordium?',
      created_at: '2026-12-05T12:00:00.000Z',
      network: 'concordium-testnet',
      budget_usdc: 1,
      payer_address: '318D53C2iF9ycmzK3QuTBZUjPw8hBLMYdRwAhBQXjiqipPGJV7',
      funding_transaction_id: 'b'.repeat(64),
      status: 'completed',
    },
    result: {
      answer: 'Concordium is a layer-1 blockchain with identity at the protocol layer.',
      citationsUsed: [{ id: '22222222-3333-4444-5555-666666666666', title: 'Concordium docs', url: 'https://docs.concordium.com' }],
      purchasedSources: [
        {
          id: '22222222-3333-4444-5555-666666666666',
          title: 'Concordium docs',
          url: 'https://docs.concordium.com',
          paymentStatus: 'confirmed',
          receipt: { txHash: 'c'.repeat(64) },
        },
      ],
      refunded: false,
      refundReason: null,
    },
    decisions: [
      { source_id: '22222222-3333-4444-5555-666666666666', reasoning: 'Relevant: directly answers the query.' },
      { source_id: '22222222-3333-4444-5555-666666666666', reasoning: '[Grounding Verified: 0.92] The answer is supported by the source.' },
    ],
    sources: [
      { id: '22222222-3333-4444-5555-666666666666', url: 'https://docs.concordium.com', title: 'Concordium docs', price_usdc: 0.1 },
    ],
  };
}

async function main() {
  // ---- Pure functions: compile record.ts standalone and require it ----
  console.log('Pure functions (record.ts compiled standalone)');
  const outDir = mkdtempSync(join(tmpdir(), 'anchor-record-test-'));
  let record;
  try {
    execSync(
      `npx tsc src/lib/concordium/record.ts --outDir ${outDir} --module commonjs --target es2022 --moduleResolution node --esModuleInterop --skipLibCheck`,
      { stdio: 'pipe' }
    );
    record = createRequire(import.meta.url)(join(outDir, 'record.js'));
  } catch (e) {
    check('record.ts compiles standalone', false, String(e.message || e).slice(0, 300));
    console.log(`\nSmoke test: ${passed} passed, ${failed} failed`);
    process.exit(1);
  }
  try {
    const a = record.buildCanonicalRecord(sampleInput());
    const b = record.buildCanonicalRecord(sampleInput());
    check('5a same input -> same record hash', record.hashCanonicalRecord(a) === record.hashCanonicalRecord(b));
    check('5b record is the Concordium rail (payment CCD, 1 CCD)', a.payment.rail === 'concordium-x402' && a.payment.currency === 'CCD' && a.payment.amount === '1', JSON.stringify(a.payment));
    check('5c grounding score parsed from the audit row', a.citations[0].groundingScore === 0.92, JSON.stringify(a.citations[0]));
    check('5d payout tx hash carried into the record', a.citations[0].payoutTxHash === 'c'.repeat(64));
    check('5e answer hash is the SHA-256 of the served answer', a.answerSha256 === record.sha256Hex(sampleInput().result.answer));

    const changedPrice = sampleInput();
    changedPrice.sources[0].price_usdc = 0.2;
    check('5f citation price change -> different hash', record.hashCanonicalRecord(record.buildCanonicalRecord(changedPrice)) !== record.hashCanonicalRecord(a));

    const changedAnswer = sampleInput();
    changedAnswer.result.answer = 'Something else entirely.';
    check('5g answer change -> different hash', record.hashCanonicalRecord(record.buildCanonicalRecord(changedAnswer)) !== record.hashCanonicalRecord(a));

    const payload = record.buildAnchorPayload(SESSION_ID, RECORD_HASH);
    check('6a anchor payload is 105 bytes', payload.length === 105, `got ${payload.length}`);
    check('6b anchor payload text shape', payload.toString('utf-8') === `CF1:${SESSION_ID}:${RECORD_HASH}`);
    const parsed = record.parseAnchorPayload(payload);
    check('6c payload round-trips', parsed?.version === 'CF1' && parsed?.sessionId === SESSION_ID && parsed?.recordHash === RECORD_HASH, JSON.stringify(parsed));
    let threw = false;
    try {
      record.buildAnchorPayload('x'.repeat(300), RECORD_HASH);
    } catch {
      threw = true;
    }
    check('6d oversized payload throws', threw);
    check('6e garbage payload does not parse', record.parseAnchorPayload(Buffer.from('not an anchor', 'utf-8')) === null);

    // Energy cost for the exact payload size the design quotes (568 NRG).
    const { Transaction, DataBlob } = await import('@concordium/web-sdk');
    const { AccountAddress, SequenceNumber } = await import('@concordium/web-sdk');
    const tx = Transaction.registerData({
      data: new DataBlob(payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength)),
    })
      .addMetadata({ sender: AccountAddress.fromBase58('318D53C2iF9ycmzK3QuTBZUjPw8hBLMYdRwAhBQXjiqipPGJV7'), nonce: SequenceNumber.create(1) })
      .build();
    check('7 registerData energy cost is 568 NRG', Transaction.getEnergyCost(tx).value.toString() === '568', Transaction.getEnergyCost(tx).value.toString());
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }

  // ---- HTTP checks against the built app ----
  console.log('HTTP checks (next start, no anchor key)');
  const server = await startServer({});
  try {
    const r1 = await fetch(`${BASE}/api/agent/research/verify`);
    const b1 = await r1.json().catch(() => null);
    check('1 verify with no session returns 400', r1.status === 400, `got ${r1.status}`);
    check('1b 400 body explains usage', typeof b1?.usage === 'string' && b1.usage.includes('session='), JSON.stringify(b1)?.slice(0, 150));

    const r2 = await fetch(`${BASE}/api/agent/research/verify?session=not-a-uuid`);
    check('2 verify with malformed session returns 400', r2.status === 400, `got ${r2.status}`);

    const r3 = await fetch(`${BASE}/api/agent/research/verify?session=${SESSION_ID}`);
    const b3 = await r3.json().catch(() => null);
    check(
      '3 verify with unknown session returns a JSON error, no crash',
      (r3.status === 404 || r3.status >= 500) && typeof b3?.error === 'string',
      `got ${r3.status}: ${JSON.stringify(b3)?.slice(0, 150)}`
    );

    const r4 = await fetch(`${BASE}/api/agent/research?q=what+is+concordium`);
    const b4 = await r4.json().catch(() => null);
    const accepts4 = b4?.accepts || [];
    check('4a no-payment research still returns 402', r4.status === 402, `got ${r4.status}`);
    check('4b 402 still lists the 4 Arc entries', accepts4.length === 4, `got ${accepts4.length}`);
    check(
      '4c 402 has NO Concordium entry (anchoring changed nothing about the challenge)',
      !accepts4.some((x) => String(x?.network || '').startsWith('ccd:'))
    );
  } finally {
    await stopServer(server);
  }

  console.log(`\nSmoke test: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('Smoke test crashed:', e);
  process.exit(1);
});
