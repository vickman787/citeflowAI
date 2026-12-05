// Concordium x402 LIVE test client — makes one real 1 CCD testnet payment for
// one research call. NOT run by the smoke test. Only run when the user has
// supplied everything below; it spends real (testnet) CCD.
//
// Required env:
//   CITEFLOW_BASE_URL              e.g. http://127.0.0.1:3000 (local) or a preview URL
//   CCD_PAYER_ADDRESS              testnet payer account (base58)
//   CCD_PAYER_PRIVATE_KEY          payer Ed25519 private key (hex, never commit)
//   CONCORDIUM_FACILITATOR_API_KEY facilitator key (needed by the SERVER, not
//                                  this client — the server must have it set)
//   CONCORDIUM_TREASURY_ACCOUNT    must match the server's payTo
// Optional:
//   RESEARCH_QUERY                 default: "What is Concordium?"
//
// What it does:
//   1. GET /api/agent/research?q=...            -> expects 402 with a ccd:
//      requirement (fails loudly if the rail is not advertised).
//   2. Builds + sender-signs a V1 sponsored tx with @x402/concordium
//      (nonce fetched from the node; sponsor = requirements.extra.feePayer).
//   3. Retries the GET with PAYMENT-SIGNATURE -> expects 200 + a transaction
//      hash + an answer, and prints the CCDExplorer link.
//   4. Exits non-zero on any failure. Does NOT retry a payment: if step 3
//      fails after the facilitator settled, the 1 CCD is spent — check the
//      explorer link before re-running.
//
// Run:  node test-concordium-x402-live.mjs

import { ExactConcordiumScheme } from '@x402/concordium/exact/client';
import { AccountAddress, buildBasicAccountSigner } from '@concordium/web-sdk';

const BASE = process.env.CITEFLOW_BASE_URL;
const PAYER = process.env.CCD_PAYER_ADDRESS;
const PAYER_KEY = process.env.CCD_PAYER_PRIVATE_KEY;
const TREASURY = process.env.CONCORDIUM_TREASURY_ACCOUNT;
const QUERY = process.env.RESEARCH_QUERY || 'What is Concordium?';

function fail(msg) {
  console.error(`LIVE TEST REFUSED: ${msg}`);
  process.exit(2);
}
if (!BASE) fail('set CITEFLOW_BASE_URL');
if (!PAYER) fail('set CCD_PAYER_ADDRESS');
if (!PAYER_KEY) fail('set CCD_PAYER_PRIVATE_KEY (never commit it)');
if (!TREASURY) fail('set CONCORDIUM_TREASURY_ACCOUNT');
if (!process.env.CONCORDIUM_FACILITATOR_API_KEY)
  console.warn('WARNING: CONCORDIUM_FACILITATOR_API_KEY is not set in this shell — the server still needs it; the live call will fail at verify/settle if the server lacks it.');

const url = `${BASE.replace(/\/$/, '')}/api/agent/research?q=${encodeURIComponent(QUERY)}`;

// 1. 402 challenge.
const challengeRes = await fetch(url);
if (challengeRes.status !== 402) fail(`expected 402 challenge, got ${challengeRes.status}`);
const challenge = await challengeRes.json();
const requirement = (challenge.accepts || []).find((a) => String(a?.network || '').startsWith('ccd:'));
if (!requirement) fail('402 challenge has no Concordium (ccd:) requirement — is the rail configured on the server?');
if (requirement.payTo !== TREASURY) fail(`requirement payTo ${requirement.payTo} != CONCORDIUM_TREASURY_ACCOUNT ${TREASURY}`);
console.log(`402 ok: pay ${requirement.amount} ${requirement.asset} to ${requirement.payTo}, feePayer ${requirement.extra?.feePayer}`);

// 2. Build + sign the payment (nonce fetched from the testnet node).
const scheme = new ExactConcordiumScheme({
  accountAddress: AccountAddress.fromBase58(PAYER),
  signer: buildBasicAccountSigner(PAYER_KEY),
});
const { payload } = await scheme.createPaymentPayload(2, requirement);
const paymentPayload = { x402Version: 2, accepted: requirement, payload };
const header = Buffer.from(JSON.stringify(paymentPayload)).toString('base64');
console.log('Payment built and signed as sender; sponsor slot left for the facilitator.');

// 3. Retry with payment. This spends 1 CCD on testnet.
const paidRes = await fetch(url, { headers: { 'PAYMENT-SIGNATURE': header } });
const paidBody = await paidRes.json().catch(() => null);
console.log(`Paid call status: ${paidRes.status}`);
if (paidRes.status !== 200) {
  console.log(JSON.stringify(paidBody, null, 2));
  fail('paid call did not return 200 — check the transaction on the explorer before retrying; the 1 CCD may already be spent.');
}
console.log(`Transaction: ${paidBody?.transaction}`);
console.log(`Explorer: https://testnet.ccdexplorer.io/transaction/${paidBody?.transaction}`);
console.log(`Answer (first 300 chars): ${(paidBody?.answer || '').slice(0, 300)}`);
console.log('LIVE TEST PASSED: 1 CCD settled on Concordium testnet and research ran.');
