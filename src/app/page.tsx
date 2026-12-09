import Link from 'next/link'
import { cookies } from 'next/headers'
import { createAdminClient } from '@/utils/supabase/admin'
import { getNetworkStats } from '@/lib/stats'
import LiveLedger from '@/components/LiveLedger'
import type { NetworkId } from '@/lib/network'

export default async function LandingPage() {
  const cookieStore = await cookies()
  const networkCookie = cookieStore.get('citeflow_network')?.value as NetworkId | undefined
  const isMainnet = networkCookie === 'arc-mainnet'
  const supabase = createAdminClient()

  let recentPayments: any[] = []
  let totalPaidCitations = 0

  if (isMainnet) {
    const [payRes, countRes] = await Promise.all([
      supabase
        .from('payment_authorizations')
        .select(`
          amount_usdc,
          created_at,
          sources (
            title
          )
        `)
        .eq('status', 'settled')
        .eq('network', 'arc-mainnet')
        .order('created_at', { ascending: false })
        .limit(5),
      supabase
        .from('payment_authorizations')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'settled')
        .eq('network', 'arc-mainnet'),
    ])
    recentPayments = payRes.data || []
    totalPaidCitations = countRes.count || 0
  } else {
    const [payRes, countRes] = await Promise.all([
      supabase
        .from('payment_authorizations')
        .select(`
          amount_usdc,
          created_at,
          sources (
            title
          )
        `)
        .eq('status', 'settled')
        .eq('network', 'arc-testnet')
        .order('created_at', { ascending: false })
        .limit(5),
      supabase
        .from('payment_authorizations')
        .select('*', { count: 'exact', head: true })
        .eq('status', 'settled')
        .eq('network', 'arc-testnet'),
    ])
    recentPayments = payRes.data || []
    totalPaidCitations = countRes.count || 0
  }

  // Network stats from the ledger
  const { answersServed, paidToCreators, avgAnswerCost, registeredSources } = await getNetworkStats(networkCookie)

  const initialData = {
    recentPayments,
    totalPaidCitations,
    answersServed: answersServed || 0,
    paidToCreators: paidToCreators || 0,
    avgAnswerCost: avgAnswerCost || 0,
    registeredSources: registeredSources || 0,
  }

  return (
    <div className="flex-1 flex flex-col pt-12 md:pt-24 section-spacing content-container">
      <LiveLedger initialData={initialData}>
        {/* Left: Hero copy */}
        <section className="flex flex-col max-w-[620px]">
          <div className="font-mono text-xs text-[var(--color-faint)] mb-4">
            <span className="text-[var(--color-signal-green)] font-bold">~/citeflow</span> $ init --pay-per-citation
          </div>
          <h1 className="font-mono font-semibold text-3xl md:text-4xl lg:text-[2.6rem] leading-[1.15] tracking-tight mb-5 text-[var(--color-ink)]">
            Every citation <span className="text-[var(--color-signal-green)]">pays its author</span>.
          </h1>
          <p className="text-base md:text-lg font-sans text-[var(--color-soft-ink)] mb-9 leading-relaxed">
            Ask a question, watch the agent read the registered corpus, and see USDC land in creators&apos; wallets the moment their work gets cited. No subscriptions, no scraping — just receipts.
          </p>

          <div className="flex flex-col sm:flex-row gap-4">
            <Link
              href="/research"
              className="btn btn-primary"
            >
              Start researching
            </Link>
            <Link
              href="/register-article"
              className="btn btn-secondary"
            >
              Register your work
            </Link>
          </div>

          {/* Verify any anchored record — public, no login needed. */}
          <div className="mt-10 font-mono text-sm border border-[var(--color-border-strong)] rounded-sm p-4 bg-[var(--color-panel-deep)]">
            <div className="text-xs text-[var(--color-faint)] mb-3">
              $ verify --session &lt;uuid&gt; — check any anchored record, no login needed
            </div>
            <form action="/api/agent/research/verify" method="get" className="flex flex-col sm:flex-row gap-2">
              <input
                name="session"
                required
                placeholder="3fc2cdd4-922c-466b-bae6-4c3a8c400418"
                className="input-field flex-1"
              />
              <button type="submit" className="btn btn-secondary">
                Verify record
              </button>
            </form>
            <div className="mt-3 text-xs">
              <Link
                href="/api/agent/research/verify?session=3fc2cdd4-922c-466b-bae6-4c3a8c400418"
                className="underline text-[var(--color-signal-green)]"
              >
                Try the demo record →
              </Link>
            </div>
          </div>
        </section>
      </LiveLedger>
    </div>
  )
}
