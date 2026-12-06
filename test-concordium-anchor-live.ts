// Concordium anchoring LIVE test — submits a REAL registerData anchor on
// testnet and reads it back. Spends ~6 testnet CCD from the anchor account.
// Gated: refuses to run without the anchor account + private key.
//
// Required env:
//   CONCORDIUM_ANCHOR_ACCOUNT      (50-char base58 testnet account)
//   CONCORDIUM_ANCHOR_PRIVATE_KEY  (64-hex Ed25519 private key)
// Optional:
//   CONCORDIUM_GRPC_URL            (default grpc.testnet.concordium.com:20000)
//
// Run:  npx -y tsx@4.20.6 test-concordium-anchor-live.ts
// (tsx runs the TypeScript modules directly; the tsc-compile approach was
// abandoned — the repo tsconfig's module/bundler settings make standalone
// compilation of these modules fail in three different ways.)
// Exit 2 = missing env (not a failure), 0 = anchor landed and verified,
// 1 = anchor submitted but verification failed, or submit failed.
//
// The key is read from env only and never printed, logged, or written to a
// file. Nothing is pushed or deployed by this script.

import {
  buildCanonicalRecord,
  buildAnchorPayload,
  hashCanonicalRecord,
} from './src/lib/concordium/record';
import {
  getAnchorConfig,
  getAnchorGrpcEndpoint,
  submitAnchor,
  verifyAnchorOnChain,
} from './src/lib/concordium/anchoring';

const ACCOUNT = process.env.CONCORDIUM_ANCHOR_ACCOUNT || '';
const PRIVATE_KEY = process.env.CONCORDIUM_ANCHOR_PRIVATE_KEY || '';
if (!ACCOUNT || !/^[1-9A-HJ-NP-Za-km-z]{50}$/.test(ACCOUNT) || !/^[0-9a-fA-F]{64}$/.test(PRIVATE_KEY)) {
  console.log('Live anchor test needs CONCORDIUM_ANCHOR_ACCOUNT + CONCORDIUM_ANCHOR_PRIVATE_KEY in env.');
  console.log('The anchor account is a dedicated testnet account the user creates in the Concordium Wallet app.');
  process.exit(2);
}

const SESSION_ID = '33333333-4444-5555-6666-777777777777';

async function main() {
  const input = {
    session: {
      id: SESSION_ID,
      query: 'Live anchor test — what is Concordium?',
      created_at: new Date().toISOString(),
      network: 'concordium-testnet',
      budget_usdc: 1,
      payer_address: ACCOUNT,
      funding_transaction_id: 'd'.repeat(64),
      status: 'completed',
    },
    result: {
      answer: 'Live anchor test answer.',
      citationsUsed: [{ id: '44444444-5555-6666-7777-888888888888', title: 'Test source', url: 'https://example.com' }],
      purchasedSources: [
        { id: '44444444-5555-6666-7777-888888888888', title: 'Test source', url: 'https://example.com', paymentStatus: 'confirmed', receipt: { txHash: 'e'.repeat(64) } },
      ],
      refunded: false,
      refundReason: null,
    },
    decisions: [
      { source_id: '44444444-5555-6666-7777-888888888888', reasoning: '[Grounding Verified: 0.88] Supported.' },
    ],
    sources: [
      { id: '44444444-5555-6666-7777-888888888888', url: 'https://example.com', title: 'Test source', price_usdc: 0.1 },
    ],
  };
  const canonical = buildCanonicalRecord(input);
  const recordHash = hashCanonicalRecord(canonical);
  const payload = buildAnchorPayload(SESSION_ID, recordHash);
  console.log('record hash:', recordHash);
  console.log('anchor payload:', payload.toString('utf-8'));

  const config = getAnchorConfig();
  if (!config) {
    console.log('FAIL: anchor config did not load from env');
    process.exit(1);
  }
  const submission = await submitAnchor(config, payload);
  console.log('anchor submitted. tx:', submission.transactionHash);
  console.log('block:', submission.blockHash, '| energy (NRG):', submission.energyCost);
  console.log('explorer: https://testnet.ccdexplorer.io/transaction/' + submission.transactionHash);

  const check = await verifyAnchorOnChain(
    getAnchorGrpcEndpoint(),
    submission.transactionHash,
    payload
  );
  console.log('chain check:', JSON.stringify(check, null, 2));
  if (check.finalized && check.isRegisterData && check.matches) {
    console.log('LIVE ANCHOR VERIFIED: the bytes on chain match the record hash.');
    process.exit(0);
  }
  console.log('FAIL: anchor landed but the chain check did not match.');
  process.exit(1);
}

main().catch((e) => {
  console.error('Live anchor test crashed:', e);
  process.exit(1);
});
