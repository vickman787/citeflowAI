// Concordium x402 (testnet) — facilitator client + payment requirements.
//
// The server side needs no @x402/concordium import: verify/settle are plain
// HTTPS POSTs to the Concordium-hosted facilitator, the same pattern the fellow
// Trusted Agents entrant (accountable-report-inbox) runs in production.
// The package is only a dependency for the test client (test-concordium-x402-*).
//
// Fail-closed: missing config, or any facilitator failure, disables the rail.
// The 402 challenge must never advertise a rail that cannot settle.

export const CONCORDIUM_TESTNET_CAIP2 = 'ccd:4221332d34e1694168c2a0c0b3fd0f27'
export const CONCORDIUM_FACILITATOR_URL_DEFAULT =
  'https://x402-facilitator.testnet.concordium.com/'
export const CONCORDIUM_ASSET_CCD = 'CCD'
// microCCD per CCD (6 decimals).
export const CONCORDIUM_MICROCCD_PER_CCD = 1_000_000

export interface ConcordiumConfig {
  facilitatorUrl: string
  /** Null when no key is configured: the rail is then advertised nowhere and
   * no payment can be verified (fail-closed), but the config itself is still
   * valid so a presented payment gets a clear 402 instead of a 500. */
  apiKey: string | null
  treasuryAccount: string
  /** Price per research call, atomic microCCD units, as a decimal string. */
  priceMicroCcd: string
  network: string
}

// Concordium account addresses are 50-char base58.
const CONCORDIUM_ACCOUNT_RE = /^[1-9A-HJ-NP-Za-km-z]{50}$/

// Loads the Concordium rail config. Returns null when the rail is not
// configured — i.e. no treasury account, an invalid one, a bad price, or a
// non-testnet network. The facilitator API key is NOT required here: without
// it the rail simply cannot verify anything (see getConcordiumFeePayer and
// callFacilitator), which keeps a presented payment on the 402 path instead
// of failing with a 500. There is deliberately no hardcoded payTo.
export function getConcordiumConfig(): ConcordiumConfig | null {
  const apiKey = process.env.CONCORDIUM_FACILITATOR_API_KEY || null
  const treasuryAccount = process.env.CONCORDIUM_TREASURY_ACCOUNT
  if (!treasuryAccount) return null
  if (!CONCORDIUM_ACCOUNT_RE.test(treasuryAccount)) return null
  const priceCcd = Number(process.env.CONCORDIUM_RESEARCH_PRICE_CCD || '1')
  if (!Number.isFinite(priceCcd) || priceCcd <= 0) return null
  const network = process.env.CONCORDIUM_NETWORK || CONCORDIUM_TESTNET_CAIP2
  // Testnet only. Mainnet is out of scope for this port.
  if (network !== CONCORDIUM_TESTNET_CAIP2) return null
  return {
    facilitatorUrl: (
      process.env.CONCORDIUM_FACILITATOR_URL || CONCORDIUM_FACILITATOR_URL_DEFAULT
    ).replace(/\/?$/, '/'),
    apiKey,
    treasuryAccount,
    priceMicroCcd: String(Math.round(priceCcd * CONCORDIUM_MICROCCD_PER_CCD)),
    network,
  }
}

// The facilitator's sponsor account, from its /supported endpoint. The sponsor
// belongs to the facilitator and can change, so it is fetched at runtime and
// cached briefly — never hardcoded. Null means the facilitator is unreachable
// (bad key, outage, wrong shape) and the rail must stay off.
let feePayerCache: { value: string; fetchedAt: number } | null = null
const FEE_PAYER_TTL_MS = 10 * 60 * 1000

export async function getConcordiumFeePayer(
  config: ConcordiumConfig
): Promise<string | null> {
  // No key, no feePayer: the rail cannot verify anything.
  if (!config.apiKey) return null
  if (feePayerCache && Date.now() - feePayerCache.fetchedAt < FEE_PAYER_TTL_MS) {
    return feePayerCache.value
  }
  try {
    const res = await fetch(new URL('supported', config.facilitatorUrl), {
      headers: { 'X-API-KEY': config.apiKey },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    const data: any = await res.json()
    const kind = (data?.kinds || []).find(
      (k: any) => k?.network === config.network && k?.scheme === 'exact'
    )
    const feePayer = kind?.extra?.feePayer
    if (typeof feePayer !== 'string' || !feePayer) return null
    feePayerCache = { value: feePayer, fetchedAt: Date.now() }
    return feePayer
  } catch {
    return null
  }
}

export interface ConcordiumRequirement {
  scheme: string
  network: string
  asset: string
  amount: string
  payTo: string
  maxTimeoutSeconds: number
  extra: { feePayer: string }
}

// The canonical requirement, built from our own config. The client's echoed
// `accepted` is never trusted for amount / asset / payTo.
export function buildConcordiumRequirement(
  config: ConcordiumConfig,
  feePayer: string
): ConcordiumRequirement {
  return {
    scheme: 'exact',
    network: config.network,
    asset: CONCORDIUM_ASSET_CCD,
    amount: config.priceMicroCcd,
    payTo: config.treasuryAccount,
    maxTimeoutSeconds: 600,
    extra: { feePayer },
  }
}

// One x402 v2 requirement for the 402 challenge, or null when the rail is not
// usable right now (unconfigured, or the facilitator did not answer).
export async function getConcordiumResearchAccept(): Promise<ConcordiumRequirement | null> {
  const config = getConcordiumConfig()
  if (!config) return null
  const feePayer = await getConcordiumFeePayer(config)
  if (!feePayer) return null
  return buildConcordiumRequirement(config, feePayer)
}

async function callFacilitator(
  config: ConcordiumConfig,
  path: 'verify' | 'settle',
  body: unknown
): Promise<any> {
  if (!config.apiKey) {
    throw new Error('Concordium facilitator API key is not configured')
  }
  const res = await fetch(new URL(path, config.facilitatorUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': config.apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  })
  const data: any = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(
      `Concordium facilitator ${path} failed: HTTP ${res.status}` +
        (data?.error ? ` — ${data.error}` : '')
    )
  }
  return data
}

export async function verifyConcordiumPayment(
  config: ConcordiumConfig,
  paymentPayload: unknown,
  requirement: ConcordiumRequirement
): Promise<{ isValid: boolean; payer: string; invalidReason: string }> {
  const data = await callFacilitator(config, 'verify', {
    x402Version: 2,
    paymentPayload,
    paymentRequirements: requirement,
  })
  return {
    isValid: data?.isValid === true,
    payer: typeof data?.payer === 'string' ? data.payer : '',
    invalidReason: typeof data?.invalidReason === 'string' ? data.invalidReason : '',
  }
}

export async function settleConcordiumPayment(
  config: ConcordiumConfig,
  paymentPayload: unknown,
  requirement: ConcordiumRequirement
): Promise<{
  success: boolean
  transaction: string
  payer: string
  errorReason: string
}> {
  const data = await callFacilitator(config, 'settle', {
    x402Version: 2,
    paymentPayload,
    paymentRequirements: requirement,
  })
  return {
    success: data?.success === true,
    transaction: typeof data?.transaction === 'string' ? data.transaction : '',
    payer: typeof data?.payer === 'string' ? data.payer : '',
    errorReason: typeof data?.errorReason === 'string' ? data.errorReason : '',
  }
}

// The signed V1 transaction's sender + account nonce. Together they identify
// one payment authorization for the replay guard. Null when the payload is
// not a well-formed Concordium payment.
export function extractConcordiumTxIdentity(
  paymentPayload: any
): { sender: string; nonce: string } | null {
  const tx = paymentPayload?.payload?.signedTransaction
  const sender = tx?.header?.sender
  const nonce = tx?.header?.nonce
  if (typeof sender !== 'string' || !sender) return null
  if (nonce === undefined || nonce === null) return null
  return { sender, nonce: String(nonce) }
}
