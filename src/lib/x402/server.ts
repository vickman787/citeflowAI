import { x402ResourceServer, x402HTTPResourceServer, type RoutesConfig, type FacilitatorClient } from '@x402/core/server'
import { BatchFacilitatorClient, GatewayEvmScheme } from '@circle-fin/x402-batching/server'
import { NETWORKS } from '@/lib/network'
import {
  getConcordiumResearchAccept as buildConcordiumResearchAccept,
  type ConcordiumRequirement,
} from '@/lib/x402/concordium'

// Circle's testnet and mainnet Gateway facilitators. Kept as BatchFacilitatorClient
// references (not cast) so the custom batched rail can call verify/settle directly.
const testnetFacilitatorClient = new BatchFacilitatorClient({
  url: 'https://gateway-api-testnet.circle.com',
})

const mainnetFacilitatorClient = new BatchFacilitatorClient({
  url: 'https://gateway-api.circle.com',
  // Arc mainnet Gateway requires the X-ARC-PRIVATE-MAINNET-ENABLED header on
  // verify/settle/supported calls. Without it, batched (Circle Agent Wallet)
  // payments against Arc mainnet cannot complete.
  arcPrivateMainnet: true,
})

const coreServer = new x402ResourceServer([
  testnetFacilitatorClient as unknown as FacilitatorClient,
  mainnetFacilitatorClient as unknown as FacilitatorClient,
])

// GatewayEvmScheme merges facilitator extra data (verifyingContract, EIP-712 domain, USDC address)
// Register both Arc Testnet and Arc Mainnet
coreServer.register('eip155:5042002', new GatewayEvmScheme())
coreServer.register('eip155:5042', new GatewayEvmScheme())

export const AGENT_TREASURY_ADDRESS = process.env.AGENT_TREASURY_ADDRESS || '0x4465bfaa087d1cc8ed8b8bdb49fd28844d553e97'
export const AGENT_TREASURY_ADDRESS_MAINNET = process.env.AGENT_TREASURY_ADDRESS_MAINNET || '0x30d20839e4279358dd0c908cb7d96424e683aba3'

export const RESEARCH_PAYMENT_ACCEPTS = [
  // Arc Mainnet: Standard x402 Exact EIP-3009 (for OKX Agent Wallet and universal x402 agents)
  {
    scheme: 'exact',
    network: 'eip155:5042',
    amount: '1000000',
    asset: NETWORKS['arc-mainnet'].usdcAddress,
    payTo: AGENT_TREASURY_ADDRESS_MAINNET,
    maxTimeoutSeconds: 2592000,
    extra: {
      name: 'USDC',
      version: '2',
    },
  },
  // Arc Mainnet: Circle Gateway Batched (for Circle Agent Wallet)
  {
    scheme: 'exact',
    network: 'eip155:5042',
    amount: '1000000',
    asset: NETWORKS['arc-mainnet'].usdcAddress,
    payTo: AGENT_TREASURY_ADDRESS_MAINNET,
    maxTimeoutSeconds: 2592000,
    extra: {
      name: 'GatewayWalletBatched',
      version: '1',
      verifyingContract: NETWORKS['arc-mainnet'].gatewayWallet,
    },
  },
  // Arc Testnet: Standard x402 Exact EIP-3009
  {
    scheme: 'exact',
    network: 'eip155:5042002',
    amount: '1000000',
    asset: NETWORKS['arc-testnet'].usdcAddress,
    payTo: AGENT_TREASURY_ADDRESS,
    maxTimeoutSeconds: 2592000,
    extra: {
      name: 'USDC',
      version: '2',
    },
  },
  // Arc Testnet: Circle Gateway Batched
  {
    scheme: 'exact',
    network: 'eip155:5042002',
    amount: '1000000',
    asset: NETWORKS['arc-testnet'].usdcAddress,
    payTo: AGENT_TREASURY_ADDRESS,
    maxTimeoutSeconds: 2592000,
    extra: {
      name: 'GatewayWalletBatched',
      version: '1',
      verifyingContract: NETWORKS['arc-testnet'].gatewayWallet,
    },
  },
]

// The Gateway batched requirement for a network, used by the custom batched rail.
export function getGatewayRequirement(network: string) {
  return RESEARCH_PAYMENT_ACCEPTS.find(
    (accept) => accept.network === network && accept.extra?.name === 'GatewayWalletBatched'
  )
}

// Direct facilitator access for the custom batched rail, which calls verify and
// settle itself instead of going through the strict x402 requirement matcher.
export function getGatewayFacilitator(network: string): BatchFacilitatorClient {
  return network === 'eip155:5042' ? mainnetFacilitatorClient : testnetFacilitatorClient
}

// Concordium x402 (testnet) requirement for the research 402 challenge.
// Returns null when the rail is not usable right now (unconfigured, or the
// facilitator did not answer /supported): the route then omits the rail from
// the challenge instead of advertising a payment that cannot settle.
// The Arc entries above are untouched; the Concordium payTo comes from env
// only and has no hardcoded fallback.
export async function getConcordiumResearchAccept(): Promise<ConcordiumRequirement | null> {
  return buildConcordiumResearchAccept()
}

export type { ConcordiumRequirement } from '@/lib/x402/concordium'

const routes: RoutesConfig = {
  'GET /api/treasury/fund': {
    accepts: [
      {
        scheme: 'exact',
        network: 'eip155:5042002', // Arc Testnet
        payTo: AGENT_TREASURY_ADDRESS,
        price: '$0.50',
        maxTimeoutSeconds: 604800,
      },
      {
        scheme: 'exact',
        network: 'eip155:5042', // Arc Mainnet
        payTo: AGENT_TREASURY_ADDRESS_MAINNET,
        price: '$0.50',
        maxTimeoutSeconds: 604800,
      },
    ],
    resource: '/api/treasury/fund',
    description: 'CiteFlow AI treasury funding',
    mimeType: 'application/json',
  },
  'GET /api/agent/research': {
    accepts: [
      {
        scheme: 'exact',
        network: 'eip155:5042002', // Arc Testnet
        payTo: AGENT_TREASURY_ADDRESS,
        price: '$1.00',
        maxTimeoutSeconds: 2592000,
      },
      {
        scheme: 'exact',
        network: 'eip155:5042', // Arc Mainnet
        payTo: AGENT_TREASURY_ADDRESS_MAINNET,
        price: '$1.00',
        maxTimeoutSeconds: 2592000,
      },
    ],
    resource: '/api/agent/research',
    description: 'CiteFlow AI grounded research answer, agent-payable via x402',
    mimeType: 'application/json',
  },
}

const httpServer = new x402HTTPResourceServer(coreServer, routes)

let initialized: Promise<void> | null = null

// Route handlers run per-request in a serverless/edge environment, but the
// resource server only needs to fetch facilitator support once — cache the
// initialize() promise so concurrent requests share a single init.
//
// On failure the cache is cleared so a transient facilitator outage does not
// permanently brick the endpoint: the next request retries initialization.
export async function getX402Server() {
  if (!initialized) {
    initialized = httpServer.initialize().catch((err) => {
      initialized = null
      throw err
    })
  }
  await initialized
  return httpServer
}
