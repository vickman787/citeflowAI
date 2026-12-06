// Concordium x402 smoke test — no live payment, no funds.
//
// Boots `next start` and exercises GET /api/agent/research:
//   1. No payment          -> 402, 4 Arc accepts, NO Concordium entry
//                              (fail-closed advertising: the default
//                              Concordium-hosted facilitator 401s without
//                              a key, so the rail stays off).
//   2. Garbage payment     -> 402, no crash.
//   3. Well-formed Concordium-shaped payload -> 402 naming the facilitator
//      (proves the ccd: rail is detected and the facilitator wiring is
//      hit; the hosted facilitator is unreachable without a key).
//   4. Same as (1) with CONCORDIUM_TREASURY_ACCOUNT unset -> still no
//      Concordium entry (fail-closed on missing treasury config).
//   5. Concordium payload + too-short q -> 400 (query validation runs
//      before any payment processing).
//   6. Facilitator pointed at OpenTab (keyless) -> 402 DOES list a ccd:
//      entry whose extra has sellerToken '1783' and feePayer equal to
//      OpenTab's sponsor from its live /supported.
//   7. Same boot, garbage Concordium-shaped payload -> 402 (not 500).
//
// Boot 3 calls the real OpenTab /supported (public, keyless) — that is the
// only live call in this test; no payment is made anywhere.
//
// Run after `npm run build`:  node test-concordium-x402-smoke.mjs
// Exit code 0 = all assertions passed, 1 = any failure.
// The positive path (a real 1 CCD payment settles) needs a funded payer
// account + the server pointed at OpenTab (or a facilitator key for the
// Concordium-hosted facilitator) — see test-concordium-x402-live.mjs
// (gated, not run here).

import { spawn } from 'node:child_process';

const PORT = 31100 + (process.pid % 900); // per-run port: never collide with a stale server
const BASE = `http://127.0.0.1:${PORT}`;
const TREASURY = '318D53C2iF9ycmzK3QuTBZUjPw8hBLMYdRwAhBQXjiqipPGJV7'; // user's public testnet account
const CCD_NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';
const OPENTAB_URL = 'https://pay.useopentab.com/';
const SELLER_TOKEN = '1783'; // CiteFlow's CIS-8004 agent token id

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

// The app's proxy (middleware) creates a Supabase client on EVERY request and
// calls auth.getUser(), so the server 500s without Supabase env. The smoke
// test does not need real Supabase access (no test path reaches the database —
// the 402 path never touches it, and the Concordium path fails at the
// facilitator before any DB call), so it uses the real project URL with dummy
// keys: getUser() then just returns an auth error and the request proceeds.
// No secrets are involved.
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
    // Own process group, so stopServer can kill the whole tree: killing the
    // `npx` wrapper alone leaves the next-server grandchild listening.
    detached: true,
  });
  // Wait until the research endpoint answers (402 = up, no payment needed).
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
    // Never leave a server behind on failure: a stale server on this port
    // would make the next run test the wrong build.
    await stopServer(server);
    throw e;
  }
}

async function stopServer(server) {
  if (!server || server.exitCode !== null) return;
  try {
    // Negative pid = the whole detached process group (npx + next-server).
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

function fabricatedConcordiumPayload() {
  return {
    x402Version: 2,
    accepted: {
      scheme: 'exact',
      network: CCD_NETWORK,
      amount: '1000000',
      asset: 'CCD',
      payTo: TREASURY,
      maxTimeoutSeconds: 600,
      extra: { feePayer: TREASURY },
    },
    payload: {
      signedTransaction: {
        version: 1,
        header: {
          sender: TREASURY,
          nonce: 999999,
          expiry: 9999999999,
          numSignatures: 1,
          sponsor: { address: TREASURY, numSignatures: 1 },
        },
        payload: { type: 'transfer', toAddress: TREASURY, amount: '1000000' },
        signatures: { sender: { 0: { 0: '00' } } },
      },
      sender: TREASURY,
    },
  };
}

async function main() {
  // ---- Boot 1: treasury configured, NO facilitator key (fail-closed) ----
  console.log('Boot 1: treasury set, no facilitator key');
  let server = await startServer({ CONCORDIUM_TREASURY_ACCOUNT: TREASURY });
  try {
    // 1. No payment -> 402, Arc only.
    const r1 = await fetch(`${BASE}/api/agent/research?q=what+is+concordium`);
    const b1 = await r1.json().catch(() => null);
    check('1a no-payment returns 402', r1.status === 402, `got ${r1.status}`);
    const accepts1 = b1?.accepts || [];
    check('1b accepts has the 4 Arc entries', accepts1.length === 4, `got ${accepts1.length}`);
    check(
      '1c accepts has NO Concordium entry (fail-closed, no key)',
      !accepts1.some((a) => String(a?.network || '').startsWith('ccd:')),
      JSON.stringify(accepts1.map((a) => a?.network))
    );
    check('1d PAYMENT-REQUIRED header present', !!r1.headers.get('payment-required'));

    // 2. Garbage payment header -> 402, no crash.
    const r2 = await fetch(`${BASE}/api/agent/research?q=what+is+concordium`, {
      headers: { 'PAYMENT-SIGNATURE': 'not-json-at-all' },
    });
    check('2 garbage payment header returns 402', r2.status === 402, `got ${r2.status}`);

    // 3. Well-formed Concordium-shaped payload -> 402 naming the facilitator.
    const payloadB64 = Buffer.from(JSON.stringify(fabricatedConcordiumPayload())).toString('base64');
    const r3 = await fetch(`${BASE}/api/agent/research?q=what+is+concordium`, {
      headers: { 'PAYMENT-SIGNATURE': payloadB64 },
    });
    const b3 = await r3.json().catch(() => null);
    check('3a Concordium payload returns 402 (not 400/500)', r3.status === 402, `got ${r3.status}: ${JSON.stringify(b3)?.slice(0, 200)}`);
    check(
      '3b error names the facilitator (rail detected, facilitator unreachable without key)',
      JSON.stringify(b3 || {}).toLowerCase().includes('facilitator'),
      JSON.stringify(b3)?.slice(0, 200)
    );

    // 5. Concordium payload + too-short q -> 400 before payment processing.
    const r5 = await fetch(`${BASE}/api/agent/research?q=abc`, {
      headers: { 'PAYMENT-SIGNATURE': payloadB64 },
    });
    check('5 short q with Concordium payload returns 400', r5.status === 400, `got ${r5.status}`);
  } finally {
    await stopServer(server);
  }

  // ---- Boot 2: treasury NOT configured ----
  console.log('Boot 2: treasury unset');
  server = await startServer({ CONCORDIUM_TREASURY_ACCOUNT: '' });
  try {
    const r4 = await fetch(`${BASE}/api/agent/research?q=what+is+concordium`);
    const b4 = await r4.json().catch(() => null);
    const accepts4 = b4?.accepts || [];
    check('4a no-payment returns 402', r4.status === 402, `got ${r4.status}`);
    check(
      '4b accepts has NO Concordium entry (fail-closed, no treasury)',
      !accepts4.some((a) => String(a?.network || '').startsWith('ccd:')),
      JSON.stringify(accepts4.map((a) => a?.network))
    );
  } finally {
    await stopServer(server);
  }

  // ---- Boot 3: treasury set, facilitator = OpenTab (keyless) ----
  // The expected sponsor comes from OpenTab's live /supported, not from a
  // hardcoded address — the sponsor belongs to the facilitator.
  console.log('Boot 3: treasury set, facilitator OpenTab, no key');
  let openTabFeePayer = null;
  try {
    const supportedRes = await fetch(`${OPENTAB_URL}supported`, { signal: AbortSignal.timeout(10_000) });
    const supported = await supportedRes.json().catch(() => null);
    const kind = (supported?.kinds || []).find((k) => k?.network === CCD_NETWORK && k?.scheme === 'exact');
    openTabFeePayer = kind?.extra?.feePayer || null;
  } catch {}
  check('6a OpenTab /supported reachable with a feePayer', typeof openTabFeePayer === 'string' && !!openTabFeePayer, `got ${openTabFeePayer}`);
  server = await startServer({
    CONCORDIUM_TREASURY_ACCOUNT: TREASURY,
    CONCORDIUM_FACILITATOR_URL: OPENTAB_URL,
  });
  try {
    // 6. No payment -> 402, ccd: entry present with sellerToken + feePayer.
    const r6 = await fetch(`${BASE}/api/agent/research?q=what+is+concordium`);
    const b6 = await r6.json().catch(() => null);
    check('6b no-payment returns 402', r6.status === 402, `got ${r6.status}`);
    const accepts6 = b6?.accepts || [];
    const ccd6 = accepts6.find((a) => String(a?.network || '').startsWith('ccd:'));
    check('6c accepts HAS a Concordium entry (OpenTab, keyless)', !!ccd6, JSON.stringify(accepts6.map((a) => a?.network)));
    check('6d ccd entry extra.sellerToken is 1783', ccd6?.extra?.sellerToken === SELLER_TOKEN, JSON.stringify(ccd6?.extra));
    check(
      '6e ccd entry extra.feePayer matches OpenTab /supported sponsor',
      !!ccd6 && ccd6.extra?.feePayer === openTabFeePayer,
      `challenge feePayer ${ccd6?.extra?.feePayer}, /supported ${openTabFeePayer}`
    );
    check('6f ccd entry payTo is the treasury account', ccd6?.payTo === TREASURY, `got ${ccd6?.payTo}`);
    check('6g ccd entry amount is 1 CCD (1000000 microCCD)', ccd6?.amount === '1000000', `got ${ccd6?.amount}`);

    // 7. Garbage Concordium-shaped payload -> 402 (not 500).
    const payloadB64 = Buffer.from(JSON.stringify(fabricatedConcordiumPayload())).toString('base64');
    const r7 = await fetch(`${BASE}/api/agent/research?q=what+is+concordium`, {
      headers: { 'PAYMENT-SIGNATURE': payloadB64 },
    });
    const b7 = await r7.json().catch(() => null);
    check('7a Concordium payload returns 402 (not 400/500)', r7.status === 402, `got ${r7.status}: ${JSON.stringify(b7)?.slice(0, 200)}`);
    check(
      '7b error is a verification failure, not a crash',
      typeof b7?.error === 'string' && b7.error.toLowerCase().includes('verification failed'),
      JSON.stringify(b7)?.slice(0, 200)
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
