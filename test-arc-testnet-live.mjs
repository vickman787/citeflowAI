// Live test: one paid research call on Arc testnet (1 testnet USDC) against a
// deployed CiteFlow preview, then poll the public verify endpoint until the
// Concordium anchor lands.
//
//   PAYER_PRIVATE_KEY=0x...   EVM key of a wallet holding >= 1 Arc testnet USDC
//                             (free from https://faucet.circle.com/, chain: Arc Testnet).
//                             The key NEVER leaves this machine: it only signs an
//                             off-chain EIP-3009 authorization. No gas is needed;
//                             Circle Gateway settles the payment.
//   ENDPOINT=https://citeflow-ll1gip5y5-vickman787s-projects.vercel.app   (default)
//   QUERY="What is CiteFlow and how does it pay its sources?"              (default)
//
// Exit codes: 0 = research ran + anchor verified on chain
//             1 = paid call or anchor check failed (see output)
//             2 = missing env / usage error (nothing was sent)
import { privateKeyToAccount } from 'viem/accounts';
import { randomBytes } from 'node:crypto';

const ENDPOINT = (process.env.ENDPOINT || 'https://citeflow-ll1gip5y5-vickman787s-projects.vercel.app').replace(/\/$/, '');
const QUERY = process.env.QUERY || 'What is CiteFlow and how does it pay its sources?';
const KEY = process.env.PAYER_PRIVATE_KEY;

if (!KEY || !/^0x[0-9a-fA-F]{64}$/.test(KEY)) {
  console.error('Usage: PAYER_PRIVATE_KEY=0x... ENDPOINT=<preview url> node test-arc-testnet-live.mjs');
  console.error('The payer wallet needs >= 1 Arc testnet USDC (faucet: https://faucet.circle.com/).');
  process.exit(2);
}

const USDC_TESTNET = '0x3600000000000000000000000000000000000000';
const CHAIN_ID = 5042002;
const NETWORK = 'eip155:5042002';
const EIP3009_TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
};

const account = privateKeyToAccount(KEY);
console.log(`Payer: ${account.address}`);
console.log(`Endpoint: ${ENDPOINT}`);
console.log(`Query: ${QUERY}`);

// 1. Get the 402 challenge.
const researchUrl = `${ENDPOINT}/api/agent/research?q=${encodeURIComponent(QUERY)}`;
const challengeRes = await fetch(researchUrl);
if (challengeRes.status !== 402) {
  console.error(`FAIL: expected 402 challenge, got ${challengeRes.status}: ${(await challengeRes.text()).slice(0, 300)}`);
  process.exit(1);
}
const challenge = await challengeRes.json();
const accept = (challenge.accepts || []).find(
  (a) => a.network === NETWORK && a.extra?.name === 'USDC',
);
if (!accept) {
  console.error('FAIL: no Arc testnet USDC entry in the 402 challenge. Accepts:', JSON.stringify(challenge.accepts || []).slice(0, 500));
  process.exit(1);
}
console.log(`Challenge: pay ${accept.amount} ${accept.extra.name} to ${accept.payTo} on ${accept.network}`);

// 2. Sign the EIP-3009 authorization (off-chain, no gas).
const now = Math.floor(Date.now() / 1000);
const authorization = {
  from: account.address,
  to: accept.payTo,
  value: accept.amount,
  validAfter: '0',
  validBefore: String(now + 600),
  nonce: `0x${randomBytes(32).toString('hex')}`,
};
const signature = await account.signTypedData({
  domain: { name: 'USDC', version: '2', chainId: CHAIN_ID, verifyingContract: USDC_TESTNET },
  types: EIP3009_TYPES,
  primaryType: 'TransferWithAuthorization',
  message: {
    from: authorization.from,
    to: authorization.to,
    value: BigInt(authorization.value),
    validAfter: BigInt(authorization.validAfter),
    validBefore: BigInt(authorization.validBefore),
    nonce: authorization.nonce,
  },
});
console.log('Signed EIP-3009 authorization (no gas, off-chain).');

// 3. Send the paid request.
const payment = {
  x402Version: 1,
  scheme: 'exact',
  network: NETWORK,
  payload: { signature, authorization },
  accepted: accept,
};
const paidRes = await fetch(researchUrl, {
  headers: { 'X-PAYMENT': Buffer.from(JSON.stringify(payment)).toString('base64') },
});
const paidBody = await paidRes.text();
if (paidRes.status !== 200) {
  console.error(`FAIL: paid research call returned ${paidRes.status}: ${paidBody.slice(0, 500)}`);
  process.exit(1);
}
const result = JSON.parse(paidBody);
const verifyPath = result.verifyUrl || '';
// The session id lives in the verifyUrl; the response does not always carry
// a top-level sessionId, so parse it out of the URL instead of trusting the field.
const sessionId = result.sessionId || new URL(verifyPath, ENDPOINT).searchParams.get('session');
if (!sessionId) {
  console.error('FAIL: no session id in research response:', paidBody.slice(0, 300));
  process.exit(1);
}
console.log(`Research OK. sessionId: ${sessionId}`);
console.log(`verifyUrl: ${ENDPOINT}${verifyPath}`);
if (typeof result.answer === 'string') console.log(`Answer (first 300 chars): ${result.answer.slice(0, 300)}`);

// 4. Poll the verify endpoint until the anchor lands (up to ~3 minutes).
const verifyUrl = `${ENDPOINT}/api/agent/research/verify?session=${sessionId}`;
for (let attempt = 1; attempt <= 18; attempt++) {
  const vRes = await fetch(verifyUrl);
  const v = await vRes.json().catch(() => ({}));
  console.log(`Verify attempt ${attempt}: status=${v.status} anchored=${v.anchored}`);
  if (v.status === 'anchored' && v.anchored) {
    console.log('PASS: research answer anchored on Concordium testnet.');
    console.log(JSON.stringify(v, null, 2).slice(0, 1200));
    process.exit(0);
  }
  if (v.status === 'mismatch' || v.status === 'anchor_failed') {
    console.error('FAIL: anchor did not verify:', JSON.stringify(v).slice(0, 800));
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 10_000));
}
console.error('FAIL: anchor still not visible after ~3 minutes. Check the verify URL manually:', verifyUrl);
process.exit(1);
