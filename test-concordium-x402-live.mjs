// Concordium x402 LIVE test client — makes one real 1 CCD testnet payment for
// one research call. NOT run by the smoke test. Only run when the user has
// supplied everything below; it spends real (testnet) CCD.
//
// Facilitator (current): OpenTab, https://pay.useopentab.com/ — keyless,
// sponsor pays gas. The server must be configured with
// CONCORDIUM_FACILITATOR_URL=https://pay.useopentab.com/ and
// CONCORDIUM_TREASURY_ACCOUNT set to the agentWallet of seller token 1783.
// (The Concordium-hosted facilitator is the fallback: it needs
// CONCORDIUM_FACILITATOR_API_KEY instead.)
//
// Required env:
//   CITEFLOW_BASE_URL              e.g. http://127.0.0.1:3000 (local) or a preview URL
//   CCD_PAYER_ADDRESS              testnet payer account (base58)
//   CCD_PAYER_PRIVATE_KEY          payer Ed25519 private key (hex, never commit)
//   CONCORDIUM_TREASURY_ACCOUNT    must match the server's payTo
// Optional:
//   RESEARCH_QUERY                 default: "What is Concordium?"
//   CONCORDIUM_SELLER_TOKEN        default: "1783"
//   CONCORDIUM_FACILITATOR_URL     default: OpenTab; only used for the
//                                  key warning below, the server holds the
//                                  real value.
//
// What it does:
//   1. GET /api/agent/research?q=...            -> expects 402 with a ccd:
//      requirement (fails loudly if the rail is not advertised).
//   2. Builds + sender-signs a V1 sponsored tx with the Concordium web-sdk
//      directly (nonce fetched from the node; sponsor = requirements.extra.
//      feePayer). The @x402/concordium 2.19.0 client is NOT used here: its
//      createGrpcClient imports `credentials` from the web-sdk's nested
//      @grpc/grpc-js 1.14.7, which the transport (top-level 1.9.16) rejects
//      with "Channel credentials must be a ChannelCredentials object".
//      Building with the web-sdk + top-level @grpc/grpc-js works (proven
//      by the balance/nonce reads). The construction below mirrors the
//      client's own buildCcdTransfer exactly.
//      Attaches the OpenTab-required payment-identifier extension by hand.
//   3. Retries the GET with PAYMENT-SIGNATURE -> expects 200 + a transaction
//      hash + an answer, and prints the CCDExplorer link.
//   4. Exits non-zero on any failure. Does NOT retry a payment: if step 3
//      fails after the facilitator settled, the 1 CCD is spent — check the
//      explorer link before re-running.
//
// Run:  node test-concordium-x402-live.mjs

import { randomBytes } from 'node:crypto';
import {
  AccountAddress,
  CcdAmount,
  Transaction,
  TransactionExpiry,
  buildBasicAccountSigner,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { credentials } from '@grpc/grpc-js';

const BASE = process.env.CITEFLOW_BASE_URL;
const PAYER = process.env.CCD_PAYER_ADDRESS;
const PAYER_KEY = process.env.CCD_PAYER_PRIVATE_KEY;
const TREASURY = process.env.CONCORDIUM_TREASURY_ACCOUNT;
const QUERY = process.env.RESEARCH_QUERY || 'What is Concordium?';
const SELLER_TOKEN = process.env.CONCORDIUM_SELLER_TOKEN || '1783';
// The OpenTab facilitator needs no key. Warn only when the configured
// facilitator is Concordium's hosted one (the default) and no key is set.
const FACILITATOR_URL =
  process.env.CONCORDIUM_FACILITATOR_URL || 'https://pay.useopentab.com/';

function fail(msg) {
  console.error(`LIVE TEST REFUSED: ${msg}`);
  process.exit(2);
}
if (!BASE) fail('set CITEFLOW_BASE_URL');
if (!PAYER) fail('set CCD_PAYER_ADDRESS');
if (!PAYER_KEY) fail('set CCD_PAYER_PRIVATE_KEY (never commit it)');
if (!TREASURY) fail('set CONCORDIUM_TREASURY_ACCOUNT');
if (
  FACILITATOR_URL.includes('x402-facilitator.testnet.concordium.com') &&
  !process.env.CONCORDIUM_FACILITATOR_API_KEY
)
  console.warn(
    'WARNING: the configured facilitator is Concordium-hosted and CONCORDIUM_FACILITATOR_API_KEY is not set in this shell — the server still needs the key; the live call will fail at verify/settle if the server lacks it.'
  );

const url = `${BASE.replace(/\/$/, '')}/api/agent/research?q=${encodeURIComponent(QUERY)}`;

// 1. 402 challenge.
const challengeRes = await fetch(url);
if (challengeRes.status !== 402) fail(`expected 402 challenge, got ${challengeRes.status}`);
const challenge = await challengeRes.json();
const requirement = (challenge.accepts || []).find((a) => String(a?.network || '').startsWith('ccd:'));
if (!requirement) fail('402 challenge has no Concordium (ccd:) requirement — is the rail configured on the server?');
if (requirement.payTo !== TREASURY) fail(`requirement payTo ${requirement.payTo} != CONCORDIUM_TREASURY_ACCOUNT ${TREASURY}`);
if (requirement.extra?.sellerToken !== SELLER_TOKEN)
  fail(`requirement extra.sellerToken ${requirement.extra?.sellerToken} != ${SELLER_TOKEN} — the facilitator requires payTo == agentWallet(sellerToken)`);
console.log(`402 ok: pay ${requirement.amount} ${requirement.asset} to ${requirement.payTo}, feePayer ${requirement.extra?.feePayer}, sellerToken ${requirement.extra?.sellerToken}`);

// 2. Build + sign the payment (nonce fetched from the testnet node).
// Mirrors @x402/concordium's buildCcdTransfer + createPaymentPayload, but
// with the web-sdk + top-level @grpc/grpc-js (see the header note).
function toJsonSafe(value) {
  if (typeof value === 'bigint') {
    if (value > Number.MAX_SAFE_INTEGER || value < Number.MIN_SAFE_INTEGER) {
      return value.toString();
    }
    return Number(value);
  }
  if (value !== null && typeof value === 'object') {
    if (Array.isArray(value)) return value.map(toJsonSafe);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJsonSafe(v)]));
  }
  return value;
}
const feePayer = requirement.extra?.feePayer;
if (typeof feePayer !== 'string' || !feePayer) fail('requirement has no extra.feePayer');
const maxTimeoutSeconds = requirement.maxTimeoutSeconds;
if (!Number.isInteger(maxTimeoutSeconds) || maxTimeoutSeconds <= 5) {
  fail(`requirement maxTimeoutSeconds ${maxTimeoutSeconds} is not a usable integer > 5`);
}
const grpcClient = new ConcordiumGRPCNodeClient(
  'grpc.testnet.concordium.com',
  20000,
  credentials.createSsl()
);
const payerAddress = AccountAddress.fromBase58(PAYER);
const nonceResult = await grpcClient.getNextAccountNonce(payerAddress);
const nowSeconds = Math.floor(Date.now() / 1000);
const signable = Transaction.transfer({
  toAddress: AccountAddress.fromBase58(requirement.payTo),
  amount: CcdAmount.fromMicroCcd(BigInt(requirement.amount)),
})
  .addMetadata({
    sender: payerAddress,
    nonce: nonceResult.nonce,
    expiry: TransactionExpiry.fromEpochSeconds(nowSeconds + maxTimeoutSeconds - 5),
  })
  .addSponsor(AccountAddress.fromBase58(feePayer))
  .build();
const signed = await Transaction.sign(signable, buildBasicAccountSigner(PAYER_KEY));
const payload = { signedTransaction: toJsonSafe(Transaction.toJSON(signed)) };
// OpenTab requires a payment-identifier extension (16-128 chars of
// [A-Za-z0-9_-]) on every payment. @x402/concordium 2.19.0 has no extension
// support in createPaymentPayload, so attach it by hand. The resource url
// matches the OpenTab /verify example shape.
const paymentId = `pay_${randomBytes(16).toString('hex')}`;
const paymentPayload = {
  x402Version: 2,
  resource: { url },
  accepted: requirement,
  payload,
  extensions: { 'payment-identifier': { info: { required: true, id: paymentId } } },
};
const header = Buffer.from(JSON.stringify(paymentPayload)).toString('base64');
console.log(`Payment built and signed as sender; sponsor slot left for the facilitator. Payment id: ${paymentId}`);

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
console.log(`Verify URL: ${paidBody?.verifyUrl || '(none in response)'}`);
console.log(`Answer (first 300 chars): ${(paidBody?.answer || '').slice(0, 300)}`);
console.log('LIVE TEST PASSED: 1 CCD settled on Concordium testnet and research ran.');
