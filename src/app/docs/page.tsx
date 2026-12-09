'use client';

import React from 'react';
import Link from 'next/link';
import { 
  Droplet, 
  FileText, 
  Search, 
  Wallet, 
  Cpu, 
  CheckCircle, 
  Bot, 
  Coins, 
  Globe 
} from 'lucide-react';
import { useNetwork } from '@/context/NetworkContext';

// Configure Demo Video IDs
const TESTNET_VIDEO_ID = 'yTErl_OAeyI';
const MAINNET_VIDEO_ID = 'CzlEITXlk6w';
const CONCORDIUM_VIDEO_ID = '7AQCIV_ARNk'; // Concordium x402 demo v2, fixed cut (Agent 1783 narration, recorded Dec 9, 2:55)

export default function DocsPage() {
  const { network, networkId, setNetwork } = useNetwork();
  const isMainnet = networkId === 'arc-mainnet';
  // Docs-only view. 'arc' follows the global network (Arc Testnet / Arc
  // Mainnet); 'concordium' is local to this page and never touches the
  // global NetworkContext — the app's network stays on Arc underneath.
  const [docsView, setDocsView] = React.useState<'arc' | 'concordium'>('arc');

  const activeVideoId = docsView === 'concordium'
    ? CONCORDIUM_VIDEO_ID
    : isMainnet ? MAINNET_VIDEO_ID : TESTNET_VIDEO_ID;
  const activeVideoTitle = docsView === 'concordium'
    ? 'CiteFlowAI Concordium x402 Demo'
    : `CiteFlowAI ${network.name} Video Guide`;

  return (
    <div className="flex-1 flex flex-col pt-12 pb-24 content-container max-w-4xl mx-auto">
      {/* Header */}
      <div className="mb-8">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <h1 className="text-4xl md:text-5xl font-serif font-bold text-[var(--color-ink)]">
            Documentation
          </h1>

          {/* Network Switcher Pill in Docs */}
          <div className="flex items-center gap-2 p-1.5 bg-[var(--color-panel)] border border-[var(--color-border-subtle)] rounded-full text-xs font-mono shadow-sm">
            <span className="text-[var(--color-soft-ink)] px-2 flex items-center gap-1.5">
              <Globe size={14} className="text-[var(--color-olive)]" />
              Viewing for:
            </span>
            <button
              onClick={() => { setDocsView('arc'); setNetwork('arc-testnet'); }}
              className={`px-3 py-1 rounded-full transition-all ${
                docsView === 'arc' && !isMainnet
                  ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 font-bold border border-amber-500/30'
                  : 'text-[var(--color-soft-ink)] hover:text-[var(--color-ink)]'
              }`}
            >
              Arc Testnet
            </button>
            <button
              onClick={() => { setDocsView('arc'); setNetwork('arc-mainnet'); }}
              className={`px-3 py-1 rounded-full transition-all ${
                docsView === 'arc' && isMainnet
                  ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-bold border border-emerald-500/30'
                  : 'text-[var(--color-soft-ink)] hover:text-[var(--color-ink)]'
              }`}
            >
              Arc Mainnet
            </button>
            <button
              onClick={() => setDocsView('concordium')}
              className={`px-3 py-1 rounded-full transition-all ${
                docsView === 'concordium'
                  ? 'bg-sky-500/20 text-sky-700 dark:text-sky-300 font-bold border border-sky-500/30'
                  : 'text-[var(--color-soft-ink)] hover:text-[var(--color-ink)]'
              }`}
            >
              Concordium
            </button>
          </div>
        </div>

        <p className="text-lg text-[var(--color-soft-ink)] mb-6">
          {docsView === 'concordium' ? (
            <>Everything you need to know about CiteFlowAI on <strong>Concordium</strong> — the trust and verification layer: agent registry, 1 CCD x402 payments, anchored records, and public verification. USDC settlement to creators still happens on Arc.</>
          ) : (
            <>Everything you need to know about using CiteFlowAI on <strong>{network.name}</strong>, whether you are researching topics or registering intellectual property.</>
          )}
        </p>

        {docsView === 'concordium' && (
          <div className="p-4 rounded-lg border mb-8 flex items-center justify-between gap-4 bg-sky-500/10 border-sky-500/30 text-sky-900 dark:text-sky-200">
            <div className="flex items-center gap-3">
              <div className="w-2.5 h-2.5 rounded-full animate-pulse bg-sky-500" />
              <div className="text-sm">
                <span className="font-bold">Concordium Testnet</span> (Registry: <code className="font-mono">&lt;12802, 0&gt;</code> · Agent token: <code className="font-mono">1783</code> · Badge: <code className="font-mono">JyP9YYmdQng9y1zgQERtG</code>)
                <span className="opacity-75 ml-2">
                  — Trust and verification layer: registry, x402, and anchored records. USDC settlement to creators still happens on Arc.
                </span>
              </div>
            </div>
            <span className="text-xs font-mono font-semibold uppercase px-2 py-0.5 rounded bg-black/10 dark:bg-white/10">
              Testnet
            </span>
          </div>
        )}

        {/* Network Status Banner */}
        {docsView === 'arc' && (
        <div className={`p-4 rounded-lg border mb-8 flex items-center justify-between gap-4 ${
          isMainnet 
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-900 dark:text-emerald-200'
            : 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
        }`}>
          <div className="flex items-center gap-3">
            <div className={`w-2.5 h-2.5 rounded-full animate-pulse ${isMainnet ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            <div className="text-sm">
              <span className="font-bold">{network.name}</span> (Chain ID: <code className="font-mono">{network.chainId}</code>)
              <span className="opacity-75 ml-2">
                — {isMainnet ? 'Production environment with real USDC settlement' : 'Sandbox test environment with free faucet USDC'}
              </span>
            </div>
          </div>
          <span className="text-xs font-mono font-semibold uppercase px-2 py-0.5 rounded bg-black/10 dark:bg-white/10">
            {network.badge}
          </span>
        </div>
        )}

        {/* Video Guide */}
        {activeVideoId && (
          <div className="relative w-full aspect-video rounded-xl overflow-hidden shadow-lg border border-[var(--color-border-subtle)]">
            <iframe
              src={`https://www.youtube.com/embed/${activeVideoId}`}
              title={activeVideoTitle}
              className="absolute top-0 left-0 w-full h-full"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            ></iframe>
          </div>
        )}
      </div>

      {docsView === 'arc' ? (
      <div className="space-y-16">
        
        {/* Section 1: Introduction */}
        <section className="space-y-6">
          <div className="flex items-center gap-3 border-b border-[var(--color-border-subtle)] pb-2">
            <Cpu className="text-[var(--color-olive)]" size={24} />
            <h2 className="text-2xl font-serif font-bold text-[var(--color-ink)]">What is CiteFlowAI?</h2>
          </div>
          <div className="prose prose-lg text-[var(--color-ink)] font-sans leading-relaxed">
            <p>
              CiteFlowAI is a decentralized AI research terminal designed to fix the creator compensation problem in generative AI. 
              Currently, AI models are trained on millions of articles, but the original authors receive no compensation when their work is used to generate answers.
            </p>
            <p>
              CiteFlowAI changes this by introducing <strong>Pay-Per-Prompt Citations</strong>. When our AI agent synthesizes an answer using a registered knowledge base, it explicitly cites its sources and uses <strong>Circle Programmable Wallets</strong> to instantly execute USDC nanopayments to the original creators on <strong>{network.name}</strong>.
            </p>
          </div>
        </section>

        {/* Section 2: For Researchers */}
        <section className="space-y-6">
          <div className="flex items-center gap-3 border-b border-[var(--color-border-subtle)] pb-2">
            <Search className="text-[var(--color-olive)]" size={24} />
            <h2 className="text-2xl font-serif font-bold text-[var(--color-ink)]">For Researchers (Users)</h2>
          </div>
          <div className="space-y-8">
            
            <div className="bg-[var(--color-panel)] p-6 border border-[var(--color-border-subtle)] rounded shadow-sm">
              <h3 className="text-xl font-bold mb-3 flex items-center gap-2">
                <Wallet className="text-[var(--color-signal-green)]" size={20} />
                1. Connect a Web3 Wallet (No Seed Phrase Needed)
              </h3>
              <p className="text-[var(--color-soft-ink)] mb-4">
                You don&apos;t need a crypto extension like MetaMask to use CiteFlowAI. We use Circle&apos;s User-Controlled Wallets to generate a secure Web3 wallet bound to your email address, which acts as your universal login!
              </p>
              <ul className="list-disc pl-5 space-y-2 text-[var(--color-ink)]">
                <li>Click <strong>Connect Wallet</strong> in the top navigation bar.</li>
                <li>Enter your email address and verify with the One-Time Password (OTP).</li>
                <li>Create a secure PIN code to authorize future transactions.</li>
                <li>You are now authenticated on <strong>{network.name}</strong>! Your wallet address is your identity.</li>
              </ul>
            </div>

            {/* Dynamic Step 2: Faucet for Testnet vs Real USDC for Mainnet */}
            {!isMainnet ? (
              <div className="bg-[var(--color-panel)] p-6 border border-[var(--color-border-subtle)] rounded shadow-sm">
                <h3 className="text-xl font-bold mb-3 flex items-center gap-2">
                  <Droplet className="text-blue-500" size={20} />
                  2. Get Free Testnet USDC (Faucet)
                </h3>
                <p className="text-[var(--color-soft-ink)] mb-4">
                  Since you are currently on the Arc Testnet, you can use the official Circle Faucet to receive free Testnet USDC for testing prompts.
                </p>
                <ul className="list-disc pl-5 space-y-2 text-[var(--color-ink)]">
                  <li>Copy your connected wallet address from the top navigation bar.</li>
                  <li>Click the blue <strong>Droplet Icon</strong> in the navigation bar to open the Circle Faucet.</li>
                  <li>Paste your address and request USDC on the Arc Testnet.</li>
                  <li>Wait a few seconds, and your balance will automatically update in the app!</li>
                </ul>
              </div>
            ) : (
              <div className="bg-[var(--color-panel)] p-6 border border-emerald-500/30 rounded shadow-sm bg-emerald-500/5">
                <h3 className="text-xl font-bold mb-3 flex items-center gap-2 text-emerald-950 dark:text-emerald-200">
                  <Coins className="text-emerald-600 dark:text-emerald-400" size={20} />
                  2. Fund Wallet with Arc Mainnet USDC
                </h3>
                <p className="text-[var(--color-soft-ink)] mb-4">
                  On Arc Mainnet, CiteFlowAI settles real USDC nanopayments to original creators and developers.
                </p>
                <ul className="list-disc pl-5 space-y-2 text-[var(--color-ink)]">
                  <li>Copy your connected Circle wallet address from the top navigation bar.</li>
                  <li>Send native USDC on <strong>Arc Mainnet (Chain ID: 5042)</strong> directly to your wallet address.</li>
                  <li>You can also transfer USDC into Arc via Circle Gateway or supported Arc ecosystem bridges.</li>
                  <li>Your balance will reflect in real time in the top navigation bar.</li>
                </ul>
              </div>
            )}

            <div className="bg-[var(--color-panel)] p-6 border border-[var(--color-border-subtle)] rounded shadow-sm">
              <h3 className="text-xl font-bold mb-3 flex items-center gap-2">
                <Search className="text-[var(--color-ink)]" size={20} />
                3. Ask the AI
              </h3>
              <p className="text-[var(--color-soft-ink)] mb-4">
                Once your wallet is funded, you can query the AI. You set a &quot;Max Budget&quot; for the prompt (e.g., $0.50). 
              </p>
              <ul className="list-disc pl-5 space-y-2 text-[var(--color-ink)]">
                <li>The funds are temporarily authorized using your PIN code.</li>
                <li>The AI retrieves relevant articles from our vector database and writes an answer.</li>
                <li>Based on which articles were actually cited, the settlement occurs, distributing the exact citation fees to the respective authors on <strong>{network.name}</strong>.</li>
              </ul>
            </div>

          </div>
        </section>

        {/* Section 3: For Creators */}
        <section className="space-y-6">
          <div className="flex items-center gap-3 border-b border-[var(--color-border-subtle)] pb-2">
            <FileText className="text-[var(--color-olive)]" size={24} />
            <h2 className="text-2xl font-serif font-bold text-[var(--color-ink)]">For Creators (Authors)</h2>
          </div>
          
          <div className="space-y-8">
            <div className="bg-[var(--color-paper)] p-6 border border-[var(--color-border-subtle)] rounded shadow-sm">
              <h3 className="text-xl font-bold mb-3">1. Universal Identity (Circle + Supabase)</h3>
              <p className="text-[var(--color-soft-ink)] mb-4">
                There are no separate &quot;user&quot; or &quot;creator&quot; accounts, and absolutely no passwords. Your Circle Wallet is your entire identity. The moment you connect your wallet via the navbar, our backend automatically maps your address to your creator profile for the active network ({network.name}). You never have to manually configure payment settings!
              </p>
            </div>

            <div className="bg-[var(--color-paper)] p-6 border border-[var(--color-border-subtle)] rounded shadow-sm">
              <h3 className="text-xl font-bold mb-3">2. Verify Ownership (Required Before Registering)</h3>
              <p className="text-[var(--color-soft-ink)] mb-4">
                Before you can register an article, you must prove you actually control where it lives. This exists so nobody else can register your work and collect the citation payments meant for you — CiteFlowAI will not create a source from a domain or platform handle you haven&apos;t verified, full stop.
              </p>
              <ul className="list-disc pl-5 space-y-2 text-[var(--color-ink)]">
                <li>Open the <strong>Verify Ownership</strong> panel on your Dashboard — it shows a unique verification code tied to your account.</li>
                <li>Prove control of a <strong>domain</strong> (add a meta tag or a <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">/.well-known/citeflow.txt</code> file with the code), an <strong>X</strong> account (post the code in a tweet), a <strong>Medium</strong> profile, a <strong>Substack</strong>, or an <strong>Arc House</strong> account (publish the code in a post on a public board) — then paste the link back into the panel.</li>
                <li>Once verified, that identity is <strong>permanently and exclusively yours</strong> on {network.name} — enforced at the database level, not just in the UI. You can then register any article on that domain or handle without repeating this step.</li>
                <li>You can verify as many domains and platforms as you actually own; there&apos;s no limit.</li>
              </ul>
            </div>

            <div className="bg-[var(--color-paper)] p-6 border border-[var(--color-border-subtle)] rounded shadow-sm">
              <h3 className="text-xl font-bold mb-3">3. Registering Articles</h3>
              <p className="text-[var(--color-soft-ink)] mb-4">
                Navigate to the <strong>Register Work</strong> page. Here, you can upload the contents of your research, blog posts, or intellectual property.
              </p>
              <ul className="list-disc pl-5 space-y-2 text-[var(--color-ink)]">
                <li>Provide the Title, URL, and the full content of your article.</li>
                <li>Set your own <strong>Citation Price</strong> in USDC, up to a maximum of <strong>1 USDC</strong> per citation on both testnet and mainnet.</li>
                <li>Your content is chunked, embedded into our Vector Database, and made available to the AI agent on {network.name}.</li>
              </ul>
            </div>

            <div className="bg-[var(--color-paper)] p-6 border border-[var(--color-border-subtle)] rounded shadow-sm">
              <h3 className="text-xl font-bold mb-3">4. Tracking Earnings</h3>
              <p className="text-[var(--color-soft-ink)] mb-4">
                The <strong>Dashboard</strong> provides a live view of your intellectual property. 
              </p>
              <ul className="list-disc pl-5 space-y-2 text-[var(--color-ink)]">
                <li>View all your registered articles on {network.name}.</li>
                <li>See exactly how many times each article has been cited by the AI.</li>
                <li>Watch your USDC balance grow in real-time as users and autonomous agents interact with the network.</li>
              </ul>
            </div>
          </div>
        </section>

        {/* Section 4: For Agents & Developers (x402) */}
        <section className="space-y-6">
          <div className="flex items-center gap-3 border-b border-[var(--color-border-subtle)] pb-2">
            <Bot className="text-[var(--color-signal-green)]" size={24} />
            <h2 className="text-2xl font-serif font-bold text-[var(--color-ink)]">For Agents &amp; Developers (x402 API)</h2>
          </div>
          <div className="space-y-8">

            <div className="bg-[var(--color-panel)] p-6 border border-[var(--color-border-subtle)] rounded shadow-sm">
              <p className="text-[var(--color-soft-ink)] mb-4">
                CiteFlowAI can also be called directly by other autonomous agents — no CiteFlow account, API key, or PIN prompt. The
                <code className="mx-1 px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">/api/agent/research</code>
                endpoint speaks the <a href="https://x402.org" target="_blank" rel="noopener noreferrer" className="text-[var(--color-signal-green)] underline">x402</a> protocol: send a request with no payment and it returns an HTTP <strong>402</strong> challenge; retry with a signed, gasless payment authorization and it settles the payment and returns a grounded, cited answer in one round trip.
              </p>
            </div>

            <div className="bg-[var(--color-panel)] p-6 border border-[var(--color-border-subtle)] rounded shadow-sm">
              <h3 className="text-xl font-bold mb-3">Direct SDK requirements ({network.name})</h3>
              <ul className="list-disc pl-5 space-y-2 text-[var(--color-ink)]">
                <li>Any standard EVM keypair — this isn&apos;t tied to Circle&apos;s wallet product; a plain private key works.</li>
                <li>
                  USDC and native gas on <strong>{network.name}</strong>
                  {!isMainnet ? (
                    <span>, obtainable free from the <a href="https://faucet.circle.com" target="_blank" rel="noopener noreferrer" className="text-[var(--color-signal-green)] underline">Circle Faucet</a>.</span>
                  ) : (
                    <span> on Arc Mainnet (Chain ID: <code className="font-mono">{network.chainId}</code>).</span>
                  )}
                </li>
                <li>For direct SDK integrations, a <strong>one-time on-chain deposit</strong> into Circle&apos;s Gateway contract is required. Holding USDC alone isn&apos;t enough — it must be deposited into Gateway before any signed authorization can spend it. This step costs gas; every payment after it is gasless. The MCP integration performs this deposit automatically when needed.</li>
                <li>The <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">@circle-fin/x402-batching</code> client library (or any client that implements Circle Gateway&apos;s batched signing scheme).</li>
              </ul>
            </div>

            <div className="bg-[var(--color-panel)] p-6 border border-[var(--color-border-subtle)] rounded shadow-sm">
              <h3 className="text-xl font-bold mb-3">Try it from scratch ({network.name})</h3>
              <p className="text-[var(--color-soft-ink)] mb-4 text-sm">
                A complete, standalone example configured for <strong>{network.name}</strong>:
              </p>
              <pre className="bg-[var(--color-panel-deep)] border border-[var(--color-border-subtle)] rounded p-4 overflow-x-auto text-sm font-mono text-[var(--color-ink)]">
{`mkdir citeflow-test && cd citeflow-test
npm init -y
npm install @circle-fin/x402-batching`}
              </pre>
              <p className="text-[var(--color-soft-ink)] mt-4 mb-2 text-sm">
                Save this as <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">test-x402.mjs</code>:
              </p>
              <pre className="bg-[var(--color-panel-deep)] border border-[var(--color-border-subtle)] rounded p-4 overflow-x-auto text-sm font-mono text-[var(--color-ink)]">
{`import { GatewayClient } from '@circle-fin/x402-batching/client'

const client = new GatewayClient({
  chain: '${isMainnet ? 'arc' : 'arcTestnet'}',
  privateKey: '0xYOUR_PRIVATE_KEY',
  rpcUrl: '${network.rpcUrl}',
})

await client.deposit('1.00') // one-time, funds your Gateway balance

const { data } = await client.pay(
  'https://citeflowai.xyz/api/agent/research?q=' +
    encodeURIComponent('your research question here')
)

console.log(data.answer)            // grounded, cited answer
console.log(data.purchasedSources)  // which creators just got paid`}
              </pre>
              <p className="text-[var(--color-soft-ink)] mt-4 mb-2 text-sm">
                Replace <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">0xYOUR_PRIVATE_KEY</code> and <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">&apos;your research question here&apos;</code> with your own values first.
              </p>
              <p className="text-[var(--color-soft-ink)] mt-4 mb-2 text-sm">Then run it:</p>
              <pre className="bg-[var(--color-panel-deep)] border border-[var(--color-border-subtle)] rounded p-4 overflow-x-auto text-sm font-mono text-[var(--color-ink)]">
{`node test-x402.mjs`}
              </pre>
              <p className="text-[var(--color-soft-ink)] mt-4 text-sm">
                Each call is a fixed <strong>$1.00 USDC</strong> budget. Whatever isn&apos;t spent on citations is refunded back to the paying wallet. Citation payments to creators are executed on <strong>{network.name}</strong>.
              </p>
            </div>

            <div className="bg-[var(--color-panel)] p-6 border border-[var(--color-signal-green)]/40 rounded shadow-sm">
              <h3 className="text-xl font-bold mb-3 flex items-center gap-2">
                <Wallet className="text-[var(--color-signal-green)]" size={20} />
                Recommended: OKX Agentic Wallet ({network.badge})
              </h3>
              <p className="text-[var(--color-soft-ink)] mb-4">
                OKX Agentic Wallet is the recommended wallet path for agent-to-agent CiteFlowAI research on Arc Mainnet right now. In mainnet testing, this flow handled the paid research request and unspent-budget refund more cleanly than Circle Agent Wallet&apos;s current Gateway-backed agent-wallet flow.
              </p>
              <ol className="list-decimal pl-5 space-y-2 text-[var(--color-ink)]">
                <li>Fund the OKX agent wallet with USDC on <strong>{network.name}</strong>.</li>
                <li>Have the agent call the CiteFlowAI x402 research endpoint with the research question.</li>
                <li>The endpoint returns an HTTP <strong>402</strong> payment challenge.</li>
                <li>OKX Agentic Wallet signs and submits the payment.</li>
                <li>CiteFlowAI runs the research, pays cited creators, and refunds any unspent budget to the paying wallet.</li>
              </ol>
              <p className="text-[var(--color-soft-ink)] mt-4 text-sm">
                Use the same endpoint shown above:
                <code className="mx-1 px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded">/api/agent/research?q=YOUR_ENCODED_QUESTION</code>.
                The Circle-only
                <code className="mx-1 px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded">refundAddress</code>
                parameter is not required for the OKX Agentic Wallet path.
              </p>
              <p className="text-[var(--color-soft-ink)] mt-3 text-sm">
                For public mainnet demos, use OKX Agentic Wallet, the direct SDK example, or the MCP integration below. Keep Circle Agent Wallet mainnet tests internal until its Gateway refund/reconciliation path is hardened.
              </p>
            </div>

            <div className="bg-[var(--color-panel)] p-6 border border-[var(--color-border-subtle)] rounded shadow-sm">
              <h3 className="text-xl font-bold mb-3 flex items-center gap-2">
                <Wallet className="text-[var(--color-signal-green)]" size={20} />
                Circle Agent Wallet ({network.badge}){isMainnet ? ' — paused for public mainnet use' : ' — testnet sandbox only'}
              </h3>
              <p className="text-[var(--color-soft-ink)] mb-4">
                {isMainnet
                  ? 'For now, do not use Circle Agent Wallet for public CiteFlowAI research payments on Arc Mainnet. The Circle Gateway Agent Wallet flow signs with a backing EOA and can require Gateway burn/mint reconciliation before unspent budget is refunded. Until that mainnet refund path is more predictable, agents should use the OKX Agentic Wallet flow, the direct SDK example above, or the MCP integration below.'
                  : 'On Arc Testnet, Circle Agent Wallet remains useful for sandbox testing with test USDC. The same refund-address rule still applies so the endpoint can return unspent test budget to the Agent Wallet SCA instead of the backing EOA.'}
              </p>
              <div className="mb-4 text-sm bg-[var(--color-rust)]/10 border border-[var(--color-rust)]/30 rounded p-3 text-[var(--color-soft-ink)]">
                <strong className="text-[var(--color-ink)]">
                  {isMainnet ? 'Recommended mainnet agent wallet path:' : 'Testnet note:'}
                </strong>{' '}
                {isMainnet
                  ? 'use OKX Agentic Wallet for agent-to-agent tests and demos. In our current Arc Mainnet testing, OKX handled the payment and unspent-budget refund path more cleanly. Keep Circle Agent Wallet for internal mainnet experiments only.'
                  : 'testnet uses fake USDC, so it is safe for Circle Agent Wallet experiments. Do not treat testnet behavior as proof that the Arc Mainnet refund path is production-ready.'}
              </div>
              <details className="rounded border border-[var(--color-border-subtle)] bg-[var(--color-panel-deep)]/40 p-4">
                <summary className="cursor-pointer font-semibold text-[var(--color-ink)]">
                  {isMainnet ? 'Internal Circle Agent Wallet mainnet command, experimental' : 'Circle Agent Wallet testnet command'}
                </summary>
                <p className="text-[var(--color-soft-ink)] mt-3 mb-4 text-sm">
                  The endpoint URL must include
                  <code className="mx-1 px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded">refundAddress=0xYOUR_AGENT_WALLET_ADDRESS</code>.
                  Use the same Circle Agent Wallet SCA that you pass to
                  <code className="mx-1 px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded">--address</code>.
                  Do not use the backing EOA/signer address.
                </p>
              <pre className="bg-[var(--color-panel-deep)] border border-[var(--color-border-subtle)] rounded p-4 overflow-x-auto text-sm font-mono text-[var(--color-ink)]">
{`circle services pay \\
  "https://citeflowai.xyz/api/agent/research?q=YOUR_ENCODED_QUESTION&refundAddress=0xYOUR_AGENT_WALLET_ADDRESS" \\
  --address 0xYOUR_AGENT_WALLET_ADDRESS \\
  --chain ${network.circleChain} \\
  --estimate \\
  --output json`}
              </pre>
              <p className="text-[var(--color-soft-ink)] mt-3 text-sm">
                To execute after estimating, run the same command without
                <code className="mx-1 px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded">--estimate</code>
                and add
                <code className="mx-1 px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded">--max-amount 1 --timeout 120</code>.
                This Circle Agent Wallet method is different from the direct SDK/MCP examples above because Circle Gateway signs with a backing EOA while refunds must go to the Agent Wallet SCA.
              </p>
              </details>
              <a
                href="https://github.com/vickman787/citeflowAI/blob/main/CIRCLE_AGENT_WALLET_X402.md"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex mt-4 text-sm font-semibold text-[var(--color-signal-green)] underline"
              >
                Read the complete Circle Agent Wallet guide
              </a>
            </div>

            <div className="bg-[var(--color-panel)] p-6 border border-[var(--color-signal-green)]/40 rounded shadow-sm">
              <h3 className="text-xl font-bold mb-3 flex items-center gap-2">
                <Bot className="text-[var(--color-signal-green)]" size={20} />
                Even easier: MCP integration
              </h3>
              <p className="text-[var(--color-soft-ink)] mb-4">
                If your agent runs on <a href="https://modelcontextprotocol.io" target="_blank" rel="noopener noreferrer" className="text-[var(--color-signal-green)] underline">MCP</a> (Claude, Codex, Antigravity, OpenCode, Cursor, or your own agent framework), you don&apos;t need to write any x402 signing code at all. We publish a small, self-contained MCP server — <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">mcp-server/</code> in the CiteFlow repo — that exposes the endpoint as a single tool: <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">citeflow_research</code>. It handles the Gateway deposit, signing, and payment internally; your agent just calls the tool with a question.
              </p>
              <p className="text-[var(--color-soft-ink)] mt-2 mb-4 text-sm bg-[var(--color-rust)]/10 border border-[var(--color-rust)]/30 rounded p-3">
                <strong>Set a longer tool-call timeout.</strong> A real call settles an on-chain payment and typically takes 60–100+ seconds. Most MCP clients default to a 60-second tool-call timeout, right at the edge of that, so calls will intermittently fail with a timeout error even though nothing is wrong. Set your client&apos;s per-server timeout to at least 3 minutes; the exact field is shown for each client below.
              </p>
              <p className="text-[var(--color-soft-ink)] mb-4 text-sm">Setup:</p>
              <pre className="bg-[var(--color-panel-deep)] border border-[var(--color-border-subtle)] rounded p-4 overflow-x-auto text-sm font-mono text-[var(--color-ink)]">
{`git clone https://github.com/vickman787/citeflowAI
cd citeflowAI/mcp-server
npm install
export CITEFLOW_PRIVATE_KEY=0xYOUR_PRIVATE_KEY`}
              </pre>
              <p className="text-[var(--color-soft-ink)] mt-4 mb-2 text-sm">Then point your MCP client at it, e.g. in Claude Desktop&apos;s config:</p>
              <pre className="bg-[var(--color-panel-deep)] border border-[var(--color-border-subtle)] rounded p-4 overflow-x-auto text-sm font-mono text-[var(--color-ink)]">
{`{
  "mcpServers": {
    "citeflow": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/index.mjs"],
      "timeout": 180000,
      "env": {
        "CITEFLOW_PRIVATE_KEY": "0xYOUR_PRIVATE_KEY",
        "CITEFLOW_RESEARCH_URL": "https://citeflowai.xyz/api/agent/research"
      }
    }
  }
}`}
              </pre>
              <p className="text-[var(--color-soft-ink)] mt-4 text-sm">
                Restart your client and ask it to research something — it calls <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">citeflow_research</code> on its own when relevant.
              </p>

              <h4 className="text-base font-bold mt-8 mb-3">Works the same with Codex, Antigravity, and OpenCode</h4>
              <p className="text-[var(--color-soft-ink)] mb-4 text-sm">
                Same server, same tool — CLI, IDE extension, or desktop app all work. Only the config format and location differ, since each client is a separate, independently-built product.
              </p>

              <p className="text-[var(--color-soft-ink)] mb-2 text-sm"><strong>Claude Code</strong> (CLI or VS Code extension) uses the identical <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">.mcp.json</code> format shown above — same file, same shape, whether it&apos;s the desktop app, CLI, or extension.</p>

              <p className="text-[var(--color-soft-ink)] mt-4 mb-2 text-sm"><strong>Codex</strong> (CLI or IDE extension) uses TOML at <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">~/.codex/config.toml</code>:</p>
              <pre className="bg-[var(--color-panel-deep)] border border-[var(--color-border-subtle)] rounded p-4 overflow-x-auto text-sm font-mono text-[var(--color-ink)]">
{`[mcp_servers.citeflow]
command = "node"
args = ["/absolute/path/to/mcp-server/index.mjs"]
tool_timeout_sec = 180

[mcp_servers.citeflow.env]
CITEFLOW_PRIVATE_KEY = "0xYOUR_PRIVATE_KEY"
CITEFLOW_RESEARCH_URL = "https://citeflowai.xyz/api/agent/research"`}
              </pre>

              <p className="text-[var(--color-soft-ink)] mt-4 mb-2 text-sm"><strong>Antigravity</strong> (desktop app or CLI) uses the same JSON shape as Claude, but config at <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">~/.gemini/config/mcp_config.json</code>, or workspace-local at <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">.agents/mcp_config.json</code>.</p>

              <p className="text-[var(--color-soft-ink)] mt-4 mb-2 text-sm"><strong>OpenCode</strong> (CLI) uses <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">opencode.json</code>:</p>
              <pre className="bg-[var(--color-panel-deep)] border border-[var(--color-border-subtle)] rounded p-4 overflow-x-auto text-sm font-mono text-[var(--color-ink)]">
{`{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "citeflow-research": {
      "type": "local",
      "command": ["node", "/absolute/path/to/mcp-server/index.mjs"],
      "enabled": true,
      "timeout": 180000,
      "environment": {
        "CITEFLOW_PRIVATE_KEY": "0xYOUR_PRIVATE_KEY"
      }
    }
  }
}`}
              </pre>
            </div>

          </div>
        </section>

        {/* Section 5: Circle Architecture */}
        <section className="space-y-6">
          <div className="flex items-center gap-3 border-b border-[var(--color-border-subtle)] pb-2">
            <CheckCircle className="text-[var(--color-signal-green)]" size={24} />
            <h2 className="text-2xl font-serif font-bold text-[var(--color-ink)]">Circle Web3 Architecture</h2>
          </div>
          <div className="prose prose-lg text-[var(--color-ink)] font-sans leading-relaxed">
            <p>
              CiteFlowAI is built on top of <strong>Circle Web3 Services</strong> to provide a seamless, gasless experience for non-crypto native users while maintaining decentralized settlement.
            </p>
            <ul className="list-disc pl-5 space-y-2 mt-4">
              <li><strong>User-Controlled Wallets:</strong> We use Circle&apos;s Web SDK to generate embedded wallets via Email OTP. No seed phrases are required.</li>
              <li>
                <strong>Master Treasury Escrow:</strong> To prevent forcing researchers to manually sign 5 separate transactions to pay 5 different authors, CiteFlowAI uses a Master Treasury Wallet. Researchers sign a single PIN-authorization for their &quot;Max Budget&quot; which is routed to the Treasury.
              </li>
              <li>
                <strong>Programmatic Smart Contract Routing:</strong> Once the AI agent finishes a task and determines which sources were cited, our backend securely uses Circle&apos;s Developer-Controlled Wallets API to execute batch nanopayments from the Treasury directly to the cited authors.
              </li>
              <li>
                <strong>{network.name}:</strong> All transactions are executed securely on <strong>{network.name} (Chain ID: {network.chainId})</strong> using USDC.
              </li>
            </ul>
          </div>
        </section>

      </div>
      ) : (
      <div className="space-y-16">

        {/* Section 1: Trusted agent registry + badge */}
        <section className="space-y-6">
          <div className="flex items-center gap-3 border-b border-[var(--color-border-subtle)] pb-2">
            <CheckCircle className="text-[var(--color-olive)]" size={24} />
            <h2 className="text-2xl font-serif font-bold text-[var(--color-ink)]">Trusted agent registry + badge</h2>
          </div>
          <div className="prose prose-lg text-[var(--color-ink)] font-sans leading-relaxed">
            <p>
              CiteFlowAI is registered as a trusted agent in the CIS-8004 Agent Registry on Concordium testnet — registry <code className="font-mono">&lt;12802, 0&gt;</code>, agent token <strong>1783</strong>.
            </p>
            <ul className="list-disc pl-5 space-y-2 mt-4">
              <li><strong>Agent Card:</strong> machine-readable identity, capabilities, and payment details at <a href="https://citeflowai.xyz/.well-known/agent-card.json" target="_blank" rel="noopener noreferrer" className="text-[var(--color-signal-green)] underline">/.well-known/agent-card.json</a>.</li>
              <li><strong>Verified by Concordium badge:</strong> <code className="font-mono">JyP9YYmdQng9y1zgQERtG</code>.</li>
            </ul>
            <p className="mt-4">
              <a href="https://github.com/vickman787/citeflowAI/blob/main/docs/CONCORDIUM.md" target="_blank" rel="noopener noreferrer" className="text-[var(--color-signal-green)] underline font-semibold">Read the Concordium overview</a>
            </p>
          </div>
        </section>

        {/* Section 2: x402 in CCD */}
        <section className="space-y-6">
          <div className="flex items-center gap-3 border-b border-[var(--color-border-subtle)] pb-2">
            <Coins className="text-[var(--color-olive)]" size={24} />
            <h2 className="text-2xl font-serif font-bold text-[var(--color-ink)]">x402 in CCD</h2>
          </div>
          <div className="prose prose-lg text-[var(--color-ink)] font-sans leading-relaxed">
            <p>
              The same <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">/api/agent/research</code> endpoint, paid in CCD instead of USDC: <strong>1 CCD per call</strong>.
            </p>
            <ul className="list-disc pl-5 space-y-2 mt-4">
              <li>Paid through the keyless OpenTab facilitator (<a href="https://pay.useopentab.com/" target="_blank" rel="noopener noreferrer" className="text-[var(--color-signal-green)] underline">pay.useopentab.com</a>) — the sponsor pays the gas, so no private key is needed to pay. Seller token: <code className="font-mono">1783</code>.</li>
              <li>Live proof: the demo&apos;s sponsored 1 CCD payment on the explorer — <a href="https://ccdexplorer.io/testnet/transaction/cfdae6dbb8cf71e875064a1e0481644727cf86ef5aba6f4b9d92dfe0dc40aea9" target="_blank" rel="noopener noreferrer" className="text-[var(--color-signal-green)] underline">view transaction cfdae6db…</a>.</li>
              <li>Honest note: there is no automatic CCD refund in v1 — unspent budget is reconciled manually.</li>
            </ul>
            <p className="mt-4">
              <a href="https://github.com/vickman787/citeflowAI/blob/main/docs/CONCORDIUM-X402-DESIGN.md" target="_blank" rel="noopener noreferrer" className="text-[var(--color-signal-green)] underline font-semibold">Read the Concordium x402 design</a>
            </p>
          </div>
        </section>

        {/* Section 3: Anchoring + public verify */}
        <section className="space-y-6">
          <div className="flex items-center gap-3 border-b border-[var(--color-border-subtle)] pb-2">
            <Search className="text-[var(--color-olive)]" size={24} />
            <h2 className="text-2xl font-serif font-bold text-[var(--color-ink)]">Anchoring + public verify</h2>
          </div>
          <div className="prose prose-lg text-[var(--color-ink)] font-sans leading-relaxed">
            <p>
              Every research record is hashed and anchored on Concordium with <code className="px-1.5 py-0.5 bg-[var(--color-panel-deep)] rounded text-sm">registerData</code>. Anyone can check a record with no login:
            </p>
            <pre className="bg-[var(--color-panel-deep)] border border-[var(--color-border-subtle)] rounded p-4 overflow-x-auto text-sm font-mono text-[var(--color-ink)]">
{`GET /api/agent/research/verify?session=<uuid>`}
            </pre>
            <p className="mt-4">
              Try the demo record — <a href="https://citeflowai.xyz/api/agent/research/verify?session=3fc2cdd4-922c-466b-bae6-4c3a8c400418" target="_blank" rel="noopener noreferrer" className="text-[var(--color-signal-green)] underline">open the live verify response</a>. All six checks pass: the record is anchored, the payments are confirmed, and source ownership is current.
            </p>
            <p className="mt-4">
              <a href="https://github.com/vickman787/citeflowAI/blob/main/docs/CONCORDIUM-ANCHORING-DESIGN.md" target="_blank" rel="noopener noreferrer" className="text-[var(--color-signal-green)] underline font-semibold">Read the anchoring design</a>
            </p>
          </div>
        </section>

        {/* Section 4: MCP + A2A */}
        <section className="space-y-6">
          <div className="flex items-center gap-3 border-b border-[var(--color-border-subtle)] pb-2">
            <Bot className="text-[var(--color-olive)]" size={24} />
            <h2 className="text-2xl font-serif font-bold text-[var(--color-ink)]">MCP + A2A</h2>
          </div>
          <div className="prose prose-lg text-[var(--color-ink)] font-sans leading-relaxed">
            <p>
              CiteFlowAI&apos;s agent interfaces run on Concordium too: a hosted MCP server and A2A, so other agents can call CiteFlowAI and pay in CCD.
            </p>
            <p className="mt-4">
              <a href="https://github.com/vickman787/citeflowAI/blob/main/docs/CONCORDIUM-MCP-A2A-DESIGN.md" target="_blank" rel="noopener noreferrer" className="text-[var(--color-signal-green)] underline font-semibold">Read the MCP + A2A design</a>
            </p>
          </div>
        </section>

      </div>
      )}
    </div>
  );
}
