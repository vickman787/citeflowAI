import { NextRequest, NextResponse, after } from 'next/server'
import {
  RESEARCH_PAYMENT_ACCEPTS,
  getGatewayRequirement,
  getGatewayFacilitator,
  getConcordiumResearchAccept,
} from '@/lib/x402/server'
import {
  buildConcordiumRequirement,
  extractConcordiumTxIdentity,
  getConcordiumConfig,
  getConcordiumFeePayer,
  settleConcordiumPayment,
  verifyConcordiumPayment,
} from '@/lib/x402/concordium'
import { getTreasuryAddress } from '@/lib/circle-credentials'
import { createAdminClient } from '@/utils/supabase/admin'
import { runResearchAgent } from '@/lib/ai/research-agent'
import { verifyEip3009Payment, settleEip3009Payment } from '@/lib/x402/eip3009'
import { NETWORKS } from '@/lib/network'
import { anchorSessionResult, queueResearchAnchor } from '@/lib/concordium/anchoring'

const GATEWAY_WALLETS = [
  NETWORKS['arc-mainnet'].gatewayWallet.toLowerCase(),
  NETWORKS['arc-testnet'].gatewayWallet.toLowerCase(),
]

// Async mode (?async=1): the hosted MCP/A2A transports cannot hold a
// serverless function open while research runs, so after payment settles
// the research runs in after() and the route returns 202 working
// immediately; the caller polls the session row for the completed answer.
// Sync mode (flag absent) is unchanged: 200 + the completed answer.
function isAsyncMode(request: NextRequest): boolean {
  return request.nextUrl.searchParams.get('async') === '1'
}

// Cancellation guard for background (async-mode) research: before storing
// a result produced in after(), re-read the session; if an A2A CancelTask
// marked it 'cancelled', discard the output instead of serving it.
async function storeResearchResultIfNotCancelled(
  supabase: any,
  sessionId: string,
  status: string,
  result: any
): Promise<boolean> {
  const { data } = await supabase
    .from('research_sessions')
    .select('status')
    .eq('id', sessionId)
    .single()
  if (data?.status === 'cancelled') return false
  await supabase.from('research_sessions').update({ status, result }).eq('id', sessionId)
  return true
}

function parseRawPaymentHeader(rawHeader: string | undefined | null): any | null {
  if (!rawHeader) return null
  try {
    return JSON.parse(rawHeader)
  } catch {
    try {
      const decoded = Buffer.from(rawHeader, 'base64').toString('utf-8')
      return JSON.parse(decoded)
    } catch {
      return null
    }
  }
}

// Agent payable research endpoint supporting both OKX Agent Wallet (standard x402 exact EIP 3009)
// and Circle Agent Wallet (Circle Gateway batched x402) concurrently.
export async function GET(request: NextRequest) {
  const rawAuth = request.headers.get('authorization')
  const authVal = rawAuth ? rawAuth.replace(/^Bearer\s+/i, '') : undefined
  const paymentHeader =
    request.headers.get('payment-signature') ||
    request.headers.get('x-payment') ||
    authVal ||
    undefined

  const parsedPayment = parseRawPaymentHeader(paymentHeader)

  // 1. Initial 402 challenge when no payment payload is provided
  if (!parsedPayment) {
    // The Concordium requirement is appended only when that rail is usable
    // right now (configured + facilitator reachable). Otherwise the challenge
    // lists the Arc rails only, so it never advertises a payment that cannot
    // settle.
    const accepts: unknown[] = [...RESEARCH_PAYMENT_ACCEPTS]
    try {
      const ccdAccept = await getConcordiumResearchAccept()
      if (ccdAccept) accepts.push(ccdAccept)
    } catch (ccdErr: any) {
      console.error('Concordium 402 requirement unavailable:', ccdErr?.message || ccdErr)
    }
    const challengeBody = {
      x402Version: 2,
      error: 'Payment required',
      resource: {
        url: '/api/agent/research',
        description: 'CiteFlow AI grounded research answer, agent-payable via x402',
        mimeType: 'application/json',
      },
      accepts,
    }
    const challengeBase64 = Buffer.from(JSON.stringify(challengeBody)).toString('base64')
    return NextResponse.json(challengeBody, {
      status: 402,
      headers: {
        'Content-Type': 'application/json',
        'PAYMENT-REQUIRED': challengeBase64,
        'X-PAYMENT-REQUIRED': challengeBase64,
      },
    })
  }

  // 2. Identify payment rail
  const isGatewayBatched =
    parsedPayment?.accepted?.extra?.name === 'GatewayWalletBatched' ||
    GATEWAY_WALLETS.includes(
      String(parsedPayment?.accepted?.extra?.verifyingContract || '').toLowerCase()
    )

  // Concordium x402 rail (testnet, sponsored CCD payment).
  //
  // Detected first by the accepted network: a `ccd:` payment must never fall
  // through to the EIP-3009 branch below, which would reject it as an
  // unsupported network. The payment rail is Concordium only — the research
  // corpus and creator payouts stay on Arc testnet in v1 (see below).
  const ccdAcceptedNetwork =
    parsedPayment?.accepted?.network || parsedPayment?.network || ''
  const isConcordium =
    typeof ccdAcceptedNetwork === 'string' && ccdAcceptedNetwork.startsWith('ccd:')

  if (isConcordium) {
    const ccdQuery = request.nextUrl.searchParams.get('q')
    if (!ccdQuery || ccdQuery.trim().length < 5) {
      return NextResponse.json(
        { error: 'Missing or too short "q" query parameter (min 5 characters)' },
        { status: 400 }
      )
    }

    const ccdConfig = getConcordiumConfig()
    if (!ccdConfig) {
      return NextResponse.json(
        { error: 'Concordium payments are not configured on this server' },
        { status: 500 }
      )
    }

    // The payment's own network is authoritative. Only the Concordium testnet
    // this server is configured for may pay.
    if (ccdAcceptedNetwork !== ccdConfig.network) {
      return NextResponse.json(
        { error: `Unsupported Concordium network: ${ccdAcceptedNetwork}` },
        { status: 400 }
      )
    }

    // The facilitator's sponsor account, fetched live from /supported. Without
    // it no requirement can be built and the payment cannot be verified.
    const ccdFeePayer = await getConcordiumFeePayer(ccdConfig)
    if (!ccdFeePayer) {
      return NextResponse.json(
        {
          error: 'Payment verification failed',
          details: 'Concordium facilitator unavailable (check the facilitator API key)',
        },
        { status: 402 }
      )
    }

    // Our own canonical requirement: a client must not be able to redirect the
    // payment by echoing different amount / asset / payTo in `accepted`.
    const ccdRequirement = buildConcordiumRequirement(ccdConfig, ccdFeePayer)

    const ccdIdentity = extractConcordiumTxIdentity(parsedPayment)
    if (!ccdIdentity) {
      return NextResponse.json(
        { error: 'Malformed Concordium payment payload', details: 'Missing signedTransaction header (sender/nonce)' },
        { status: 402 }
      )
    }

    let ccdVerify: { isValid: boolean; payer: string; invalidReason: string }
    try {
      ccdVerify = await verifyConcordiumPayment(ccdConfig, parsedPayment, ccdRequirement)
    } catch (verifyErr: any) {
      console.error('Concordium verify error:', verifyErr)
      return NextResponse.json(
        { error: 'Payment verification failed', details: verifyErr.message },
        { status: 402 }
      )
    }

    if (!ccdVerify.isValid || !ccdVerify.payer) {
      return NextResponse.json(
        { error: 'Payment verification failed', details: ccdVerify.invalidReason || 'requirements not satisfied' },
        { status: 402 }
      )
    }

    // The verified payer must be the account that signed the transaction.
    if (ccdVerify.payer !== ccdIdentity.sender) {
      return NextResponse.json(
        { error: 'Payment verification failed', details: 'Verified payer does not match the transaction sender' },
        { status: 402 }
      )
    }

    const ccdPayer = ccdVerify.payer
    const ccdBudget = 1.0
    const supabase = createAdminClient()

    // Replay guard: one signed (sender, nonce) pair funds one research
    // session. The facilitator also rejects a second settle of the same nonce
    // (the sender nonce is consumed), but the guard below is what stops a
    // replayed payload from serving research twice.
    const { data: ccdPriorUse } = await supabase
      .from('audit_events')
      .select('id')
      .eq('event_type', 'agent_concordium_payment_used')
      .eq('details->>sender', ccdIdentity.sender)
      .eq('details->>nonce', ccdIdentity.nonce)
      .limit(1)

    if (ccdPriorUse && ccdPriorUse.length > 0) {
      return NextResponse.json(
        { error: 'This payment authorization has already been used' },
        { status: 409 }
      )
    }

    const { data: ccdSession, error: ccdSessionError } = await supabase
      .from('research_sessions')
      .insert({
        user_id: null,
        query: ccdQuery,
        budget_usdc: ccdBudget,
        status: 'active',
        network: 'concordium-testnet',
        payer_address: ccdPayer,
      })
      .select('id')
      .single()

    if (ccdSessionError || !ccdSession) {
      console.error('Failed to create research session:', ccdSessionError)
      return NextResponse.json(
        { error: 'Failed to create research session', details: ccdSessionError?.message },
        { status: 500 }
      )
    }

    const { data: ccdGuard, error: ccdGuardError } = await supabase
      .from('audit_events')
      .insert({
        event_type: 'agent_concordium_payment_used',
        details: {
          sender: ccdIdentity.sender,
          nonce: ccdIdentity.nonce,
          payer: ccdPayer,
          sessionId: ccdSession.id,
          network: 'concordium-testnet',
        },
      })
      .select('id')
      .single()

    if (ccdGuardError || !ccdGuard) {
      // 23505 = unique_violation on the partial unique index
      // (details->>sender, details->>nonce) — the atomic backstop for the
      // pre-check above.
      if ((ccdGuardError as any)?.code === '23505') {
        await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', ccdSession.id)
        return NextResponse.json(
          { error: 'This payment authorization has already been used' },
          { status: 409 }
        )
      }
      console.error('Failed to record Concordium replay guard entry:', ccdGuardError)
      await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', ccdSession.id)
      return NextResponse.json({ error: 'Payment replay guard unavailable' }, { status: 500 })
    }

    try {
      // Settle first so the buyer's CCD is committed to the treasury before
      // any creator payout. A session that never settles never pays out.
      let ccdSettlement: { success: boolean; transaction: string; payer: string; errorReason: string }
      try {
        ccdSettlement = await settleConcordiumPayment(ccdConfig, parsedPayment, ccdRequirement)
      } catch (settleErr: any) {
        console.error('Concordium settle error:', settleErr)
        ccdSettlement = { success: false, transaction: '', payer: '', errorReason: settleErr.message }
      }

      if (!ccdSettlement.success) {
        // Known facilitator behaviour (x402-foundation/x402#4492): settle can
        // report failure after the transfer was actually sent. When a tx hash
        // came back, keep the session pending with the hash so it can be
        // reconciled on-chain instead of failing outright — and tell the
        // caller not to pay again.
        if (ccdSettlement.transaction) {
          await supabase
            .from('research_sessions')
            .update({
              status: 'funding_pending',
              funding_transaction_id: ccdSettlement.transaction,
              payer_address: ccdPayer,
            })
            .eq('id', ccdSession.id)
          return NextResponse.json(
            {
              status: 'funding_pending',
              transactionId: ccdSettlement.transaction,
              transaction: ccdSettlement.transaction,
              explorer: `https://testnet.ccdexplorer.io/transaction/${ccdSettlement.transaction}`,
              message: 'Payment settlement could not be confirmed. Do not pay again; the transaction may have landed and will be reconciled.',
            },
            { status: 202 }
          )
        }
        await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', ccdSession.id)
        return NextResponse.json(
          { error: 'Payment settlement failed', details: ccdSettlement.errorReason || 'settlement failed' },
          { status: 402 }
        )
      }

      // Record the settled transaction on the guard row, so a replayed payload
      // carrying the same tx hash is also rejected by transaction.
      await supabase
        .from('audit_events')
        .update({
          details: {
            sender: ccdIdentity.sender,
            nonce: ccdIdentity.nonce,
            payer: ccdPayer,
            sessionId: ccdSession.id,
            network: 'concordium-testnet',
            transaction: ccdSettlement.transaction,
          },
        })
        .eq('id', ccdGuard.id)

      await supabase
        .from('research_sessions')
        .update({ funding_transaction_id: ccdSettlement.transaction })
        .eq('id', ccdSession.id)

      const ccdPaymentResponseData = {
        success: true,
        transaction: ccdSettlement.transaction,
        network: ccdConfig.network,
        amount: ccdRequirement.amount,
        asset: 'CCD',
        payer: ccdPayer,
      }
      const ccdPaymentResponseBase64 = Buffer.from(
        JSON.stringify(ccdPaymentResponseData)
      ).toString('base64')

      // Run the research. walletAddress is deliberately undefined: the refund
      // machinery is USDC/Arc-only, and a Concordium base58 address must never
      // enter it. So no automatic refund runs for a Concordium-paid session;
      // the refund case is handled below with CCD-accurate wording and a
      // manual-reconciliation flag. The working network stays 'arc-testnet':
      // the corpus and creator payouts live there — the Concordium rail is
      // the payment rail only in v1, and the 1 CCD is treasury revenue.
      const ccdFinishResearch = async () => {
        const ccdResult = await runResearchAgent(
          ccdSession.id,
          ccdQuery,
          ccdBudget,
          undefined,
          undefined,
          undefined,
          'arc-testnet'
        )

        const ccdRefunded =
          (ccdResult as any).refunded === true ||
          ((ccdResult.citationsUsed?.length ?? 0) === 0 &&
            (ccdResult.purchasedSources?.length ?? 0) === 0)

        // The stock research-agent text promises a queued USDC refund, which is
        // wrong for a CCD payment. Rewrite it when a refund was claimed.
        let ccdAnswer = ccdResult.answer
        if (ccdRefunded) {
          ccdAnswer =
            'No verified source could ground an answer for this question, so no answer was produced. ' +
            'Your 1 CCD payment is held by the CiteFlow treasury and a CCD refund is pending manual reconciliation — ' +
            'it has not been refunded automatically. ' +
            `Payment transaction: ${ccdSettlement.transaction}.`
        }

        const ccdFinalStatus = ccdRefunded ? 'refund_pending' : 'completed'
        const ccdStoredResult = {
          ...ccdResult,
          answer: ccdAnswer,
          concordium: {
            payer: ccdPayer,
            transaction: ccdSettlement.transaction,
            amountMicroCcd: ccdRequirement.amount,
            asset: 'CCD',
            refundPending: ccdRefunded,
          },
        }
        const ccdStored = await storeResearchResultIfNotCancelled(
          supabase,
          ccdSession.id,
          ccdFinalStatus,
          ccdStoredResult
        )
        return { ccdResult, ccdAnswer, ccdFinalStatus, ccdStored }
      }

      // Async mode (hosted MCP/A2A): research runs after the response and
      // the caller polls the session. The anchor runs directly here, not
      // via queueResearchAnchor — after() inside after() is unreliable.
      if (isAsyncMode(request)) {
        after(async () => {
          try {
            const finished = await ccdFinishResearch()
            if (finished.ccdStored) {
              await anchorSessionResult(ccdSession.id)
            }
          } catch (ccdAsyncErr: any) {
            console.error('Async Concordium research failed:', ccdAsyncErr)
            try {
              await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', ccdSession.id)
            } catch {}
          }
        })
        return NextResponse.json(
          {
            status: 'working',
            sessionId: ccdSession.id,
            transaction: ccdSettlement.transaction,
            explorer: `https://testnet.ccdexplorer.io/transaction/${ccdSettlement.transaction}`,
            verifyUrl: `/api/agent/research/verify?session=${ccdSession.id}`,
            message: 'Research started. Poll the session for the completed answer.',
          },
          {
            status: 202,
            headers: {
              'PAYMENT-RESPONSE': ccdPaymentResponseBase64,
              'X-PAYMENT-RESPONSE': ccdPaymentResponseBase64,
            },
          }
        )
      }

      const { ccdResult, ccdAnswer, ccdFinalStatus } = await ccdFinishResearch()

      // Anchor the stored result on Concordium after the response is sent.
      // Never delays or blocks the answer; failures are recorded visibly.
      queueResearchAnchor(ccdSession.id)

      return NextResponse.json(
        {
          status: ccdFinalStatus,
          answer: ccdAnswer,
          citationsUsed: ccdResult.citationsUsed,
          purchasedSources: ccdResult.purchasedSources,
          transaction: ccdSettlement.transaction,
          explorer: `https://testnet.ccdexplorer.io/transaction/${ccdSettlement.transaction}`,
          verifyUrl: `/api/agent/research/verify?session=${ccdSession.id}`,
        },
        {
          headers: {
            'PAYMENT-RESPONSE': ccdPaymentResponseBase64,
            'X-PAYMENT-RESPONSE': ccdPaymentResponseBase64,
          },
        }
      )
    } catch (ccdErr: any) {
      try {
        await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', ccdSession.id)
      } catch {}
      return NextResponse.json({ error: ccdErr.message || 'Agent execution failed' }, { status: 500 })
    }
  }

  // Standard x402 Exact EIP 3009 Rail (OKX Agent Wallet, Goat SDK, universal x402 agents)
  if (!isGatewayBatched) {
    const query = request.nextUrl.searchParams.get('q')
    if (!query || query.trim().length < 5) {
      return NextResponse.json(
        { error: 'Missing or too short "q" query parameter (min 5 characters)' },
        { status: 400 }
      )
    }

    // The payment's own network is authoritative. A client header or query param
    // must never override which treasury the signed payment has to target.
    const acceptedNetwork = parsedPayment.accepted?.network || parsedPayment.network
    if (!['eip155:5042', 'eip155:5042002'].includes(acceptedNetwork)) {
      return NextResponse.json({ error: 'Unsupported signed payment network' }, { status: 400 })
    }
    const isMainnet = acceptedNetwork === 'eip155:5042'
    const activeNetwork = isMainnet ? 'arc-mainnet' : 'arc-testnet'
    let expectedPayTo: string
    try {
      expectedPayTo = getTreasuryAddress(activeNetwork)
    } catch (credErr: any) {
      return NextResponse.json({ error: credErr.message }, { status: 500 })
    }

    const authObj = parsedPayment.payload?.authorization || parsedPayment.payload
    const rawSig = parsedPayment.payload?.signature || parsedPayment.signature
    const eipPayload = { authorization: authObj, signature: rawSig }

    const verification = await verifyEip3009Payment(
      eipPayload,
      acceptedNetwork,
      expectedPayTo,
      '1000000'
    )

    if (!verification.valid) {
      return NextResponse.json(
        { error: 'Payment verification failed', details: verification.error },
        { status: 402 }
      )
    }

    const payerAddress = verification.payer
    const budget = 1.0

    const supabase = createAdminClient()

    // Replay guard: a signed EIP-3009 authorization carries a unique nonce and
    // can only fund one research session. Without this, a replayed authorization
    // would serve research and pay creators again before on-chain settlement
    // rejects the reused nonce.
    const authNonce = authObj?.nonce ? String(authObj.nonce) : ''
    if (authNonce) {
      const { data: priorUse } = await supabase
        .from('audit_events')
        .select('id')
        .eq('event_type', 'agent_eip3009_auth_used')
        .eq('details->>nonce', authNonce)
        .limit(1)

      if (priorUse && priorUse.length > 0) {
        return NextResponse.json(
          { error: 'This payment authorization has already been used' },
          { status: 409 }
        )
      }
    }

    const { data: session, error: sessionError } = await supabase
      .from('research_sessions')
      .insert({ user_id: null, query, budget_usdc: budget, status: 'active', network: activeNetwork })
      .select('id')
      .single()

    if (sessionError || !session) {
      console.error('Failed to create research session:', sessionError)
      return NextResponse.json(
        { error: 'Failed to create research session', details: sessionError?.message },
        { status: 500 }
      )
    }

    if (authNonce) {
      const { error: guardError } = await supabase.from('audit_events').insert({
        event_type: 'agent_eip3009_auth_used',
        details: {
          nonce: authNonce,
          payer: payerAddress,
          sessionId: session.id,
          network: activeNetwork,
        },
      })

      if (guardError) {
        // 23505 = unique_violation. A partial unique index on (details->>nonce)
        // makes this the atomic backstop for the pre-check above, closing the
        // check-then-insert race.
        if ((guardError as any).code === '23505') {
          await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', session.id)
          return NextResponse.json(
            { error: 'This payment authorization has already been used' },
            { status: 409 }
          )
        }
        console.error('Failed to record EIP-3009 replay guard entry:', guardError)
        await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', session.id)
        return NextResponse.json({ error: 'Payment replay guard unavailable' }, { status: 500 })
      }
    }

    try {
      // Settle the buyer's payment BEFORE any creator payout. The research agent
      // pays creators from the treasury; if we served and paid first and settlement
      // then failed, the treasury would absorb the loss. Settling first means an
      // unsettled authorization never triggers payouts.
      const settlement = await settleEip3009Payment(eipPayload, acceptedNetwork)

      if (!settlement.success) {
        if (settlement.txHash) {
          await supabase.from('research_sessions').update({ status: 'funding_pending',
            funding_transaction_id: settlement.txHash, payer_address: payerAddress }).eq('id', session.id)
          return NextResponse.json({ status: 'funding_pending', transactionId: settlement.txHash,
            message: 'Payment submitted but not yet confirmed. Do not pay again; an automatic refund will be queued if it confirms.' }, { status: 202 })
        }
        await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', session.id)
        return NextResponse.json(
          { error: 'Payment settlement failed', details: settlement.error },
          { status: 402 }
        )
      }

      const paymentResponseData = {
        success: settlement.success,
        transaction: settlement.txHash || 'settled',
        network: acceptedNetwork,
        amount: '1000000',
        payer: payerAddress,
      }
      const paymentResponseBase64 = Buffer.from(JSON.stringify(paymentResponseData)).toString('base64')

      const finishResearch = async () => {
        const agentResult = await runResearchAgent(
          session.id,
          query,
          budget,
          payerAddress,
          undefined,
          undefined,
          activeNetwork
        )

        const finalStatus = (agentResult as any).refunded ? 'refund_pending' : 'completed'
        const stored = await storeResearchResultIfNotCancelled(
          supabase,
          session.id,
          finalStatus,
          agentResult
        )
        return { agentResult, finalStatus, stored }
      }

      // Async mode (hosted MCP/A2A): research runs after the response and
      // the caller polls the session. The anchor runs directly here, not
      // via queueResearchAnchor — after() inside after() is unreliable.
      if (isAsyncMode(request)) {
        after(async () => {
          try {
            const finished = await finishResearch()
            if (finished.stored) {
              await anchorSessionResult(session.id)
            }
          } catch (asyncErr: any) {
            console.error('Async research failed:', asyncErr)
            try {
              await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', session.id)
            } catch {}
          }
        })
        return NextResponse.json(
          {
            status: 'working',
            sessionId: session.id,
            transaction: settlement.txHash,
            verifyUrl: `/api/agent/research/verify?session=${session.id}`,
            message: 'Research started. Poll the session for the completed answer.',
          },
          {
            status: 202,
            headers: {
              'PAYMENT-RESPONSE': paymentResponseBase64,
              'X-PAYMENT-RESPONSE': paymentResponseBase64,
            },
          }
        )
      }

      const { agentResult, finalStatus } = await finishResearch()

      // Anchor the stored result on Concordium after the response is sent.
      queueResearchAnchor(session.id)

      return NextResponse.json(
        {
          status: finalStatus,
          answer: agentResult.answer,
          citationsUsed: agentResult.citationsUsed,
          purchasedSources: agentResult.purchasedSources,
          transaction: settlement.txHash,
          verifyUrl: `/api/agent/research/verify?session=${session.id}`,
        },
        {
          headers: {
            'PAYMENT-RESPONSE': paymentResponseBase64,
            'X-PAYMENT-RESPONSE': paymentResponseBase64,
          },
        }
      )
    } catch (err: any) {
      try {
        await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', session.id)
      } catch {}
      return NextResponse.json({ error: err.message || 'Agent execution failed' }, { status: 500 })
    }
  }

  // Circle Gateway Batched Rail (Circle Agent Wallet).
  //
  // Deliberately bypasses the strict x402 requirement matcher. Circle CLI
  // normalizes addresses (checksummed payTo/asset) and drops extra fields
  // (minValiditySeconds, assets[]) from the echoed `accepted`, which the matcher
  // rejects with "No matching payment requirements". We verify and settle
  // directly with the Gateway facilitator using our own canonical requirement.
  const gwQuery = request.nextUrl.searchParams.get('q')
  if (!gwQuery || gwQuery.trim().length < 5) {
    return NextResponse.json(
      { error: 'Missing or too short "q" query parameter (min 5 characters)' },
      { status: 400 }
    )
  }

  const gwNetwork = parsedPayment?.accepted?.network || parsedPayment?.network || 'eip155:5042'
  const gwIsMainnet = gwNetwork === 'eip155:5042'
  const gwActiveNetwork = gwIsMainnet ? 'arc-mainnet' : 'arc-testnet'

  const gwBase = getGatewayRequirement(gwNetwork)
  if (!gwBase) {
    return NextResponse.json({ error: `Unsupported payment network: ${gwNetwork}` }, { status: 400 })
  }

  // Use our own amount/asset/payTo (a client must not be able to redirect the
  // payment), but take the EIP-712 domain fields from what the client echoed so
  // Circle verifies the signature against the domain the wallet actually used.
  const gwAcceptedExtra = (parsedPayment?.accepted?.extra || {}) as Record<string, unknown>
  const gwRequirement = {
    scheme: gwBase.scheme,
    network: gwBase.network,
    amount: gwBase.amount,
    asset: gwBase.asset,
    payTo: gwBase.payTo,
    maxTimeoutSeconds: gwBase.maxTimeoutSeconds,
    extra: { ...gwBase.extra, ...gwAcceptedExtra },
  }

  const gwFacilitator = getGatewayFacilitator(gwNetwork)

  let gwVerify: any
  try {
    gwVerify = await gwFacilitator.verify(parsedPayment, gwRequirement)
  } catch (verifyErr: any) {
    console.error('Gateway verify error:', verifyErr)
    return NextResponse.json({ error: 'Payment verification failed', details: verifyErr.message }, { status: 402 })
  }

  if (!gwVerify?.isValid) {
    return NextResponse.json(
      { error: 'Payment verification failed', details: gwVerify?.invalidReason || 'requirements not satisfied' },
      { status: 402 }
    )
  }

  const gwBudget = parseFloat(gwRequirement.amount) / 1_000_000
  const gwAuthorization = (parsedPayment?.payload?.authorization || {}) as { from?: string; nonce?: string }
  // Circle Gateway Agent Wallet payments are signed by a backing EOA, but the
  // user-controlled account is the SCA passed to Circle CLI as --address. Refunds
  // must return to that SCA when supplied, because funds sent to the backing EOA
  // may not be movable by the user.
  const gwPaymentPayer = gwVerify.payer || gwAuthorization.from
  if (!gwPaymentPayer || !/^0x[0-9a-f]{40}$/i.test(gwPaymentPayer)) {
    return NextResponse.json({ error: 'Verified payment has no valid payer address' }, { status: 402 })
  }

  const requestedRefundAddress = request.nextUrl.searchParams.get('refundAddress')?.trim()
  if (!requestedRefundAddress || !/^0x[0-9a-f]{40}$/i.test(requestedRefundAddress)) {
    return NextResponse.json(
      {
        error: 'Circle Agent Wallet payments must include refundAddress=<agent wallet SCA>',
        details:
          'Use the same Circle Agent Wallet address passed to circle services pay --address. Circle Gateway signs with a backing EOA, but unspent budget must refund to the user-controlled Agent Wallet SCA.',
      },
      { status: 400 }
    )
  }

  const gwRefundAddress = requestedRefundAddress.toLowerCase()
  if (gwRefundAddress === gwPaymentPayer.toLowerCase()) {
    return NextResponse.json(
      {
        error: 'refundAddress appears to be the Circle backing EOA',
        details:
          'Do not use the signer/backing EOA as refundAddress. Use the Circle Agent Wallet SCA shown by circle wallet list and passed to circle services pay --address.',
      },
      { status: 400 }
    )
  }
  const gwNonce = gwAuthorization.nonce ? String(gwAuthorization.nonce) : ''

  const supabase = createAdminClient()

  // Replay guard: same event type and unique index as the standard rail, so a
  // signed authorization nonce can never fund two sessions on either rail.
  if (gwNonce) {
    const { data: priorUse } = await supabase
      .from('audit_events')
      .select('id')
      .eq('event_type', 'agent_eip3009_auth_used')
      .eq('details->>nonce', gwNonce)
      .limit(1)

    if (priorUse && priorUse.length > 0) {
      return NextResponse.json({ error: 'This payment authorization has already been used' }, { status: 409 })
    }
  }

  const { data: session, error: sessionError } = await supabase
    .from('research_sessions')
    .insert({ user_id: null, query: gwQuery, budget_usdc: gwBudget, status: 'active', network: gwActiveNetwork })
    .select('id')
    .single()

  if (sessionError || !session) {
    console.error('Failed to create research session:', sessionError)
    return NextResponse.json(
      { error: 'Failed to create research session', details: sessionError?.message },
      { status: 500 }
    )
  }

  if (gwNonce) {
    const { error: guardError } = await supabase.from('audit_events').insert({
      event_type: 'agent_eip3009_auth_used',
      details: {
        nonce: gwNonce,
        payer: gwPaymentPayer,
        refundAddress: gwRefundAddress,
        signer: gwAuthorization.from,
        verifiedPayer: gwVerify.payer,
        sessionId: session.id,
        network: gwActiveNetwork,
      },
    })
    if (guardError) {
      if ((guardError as any).code === '23505') {
        await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', session.id)
        return NextResponse.json({ error: 'This payment authorization has already been used' }, { status: 409 })
      }
      console.error('Failed to record Gateway replay guard entry:', guardError)
      await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', session.id)
      return NextResponse.json({ error: 'Payment replay guard unavailable' }, { status: 500 })
    }
  }

  try {
    // Settle first so the buyer's funds are committed to the treasury before any
    // creator payout or refund runs. A session that never settles never pays out.
    let gwSettlement: any
    try {
      gwSettlement = await gwFacilitator.settle(parsedPayment, gwRequirement)
    } catch (settleErr: any) {
      console.error('Gateway settle error:', settleErr)
      gwSettlement = { success: false, errorReason: settleErr.message }
    }

    if (!gwSettlement?.success) {
      await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', session.id)
      return NextResponse.json(
        { error: 'Payment settlement failed', details: gwSettlement?.errorReason || 'settlement failed' },
        { status: 402 }
      )
    }

    // Move the buyer's funds from the treasury's Gateway balance onto the chain,
    // so creator payouts and the unspent refund have on-chain float to draw from.
    // The Gateway batch can take a moment to credit the balance, so poll briefly.
    if (gwActiveNetwork === 'arc-mainnet') {
      try {
        const { autoDisburseGatewayBalance, getTreasuryGatewayBalance } = await import(
          '@/lib/payments/gateway_disbursement'
        )
        const expected = parseFloat(gwRequirement.amount) / 1_000_000
        const deadline = Date.now() + 8000
        while (Date.now() < deadline) {
          const bal = await getTreasuryGatewayBalance()
          if (bal + 0.0005 >= expected) break
          await new Promise((resolve) => setTimeout(resolve, 1500))
        }
        const sweep = await autoDisburseGatewayBalance('arc-mainnet')
        if (!sweep.success) {
          console.warn('Pre-research Gateway sweep did not complete:', sweep.message)
        }
      } catch (sweepErr: any) {
        console.error('Pre-research Gateway sweep error:', sweepErr)
      }
    }

    const paymentResponseData = {
      success: true,
      transaction: gwSettlement.transaction,
      network: gwNetwork,
      amount: gwRequirement.amount,
      payer: gwPaymentPayer,
      refundAddress: gwRefundAddress,
    }
    const paymentResponseBase64 = Buffer.from(JSON.stringify(paymentResponseData)).toString('base64')

    const gwFinishResearch = async () => {
      const agentResult = await runResearchAgent(
        session.id,
        gwQuery,
        gwBudget,
        gwRefundAddress,
        undefined,
        undefined,
        gwActiveNetwork
      )

      const finalStatus = (agentResult as any).refunded ? 'refund_pending' : 'completed'
      const stored = await storeResearchResultIfNotCancelled(
        supabase,
        session.id,
        finalStatus,
        agentResult
      )
      return { agentResult, finalStatus, stored }
    }

    // Async mode (hosted MCP/A2A): research runs after the response and
    // the caller polls the session. The anchor runs directly here, not
    // via queueResearchAnchor — after() inside after() is unreliable.
    if (isAsyncMode(request)) {
      after(async () => {
        try {
          const finished = await gwFinishResearch()
          if (finished.stored) {
            await anchorSessionResult(session.id)
          }
        } catch (gwAsyncErr: any) {
          console.error('Async Gateway research failed:', gwAsyncErr)
          try {
            await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', session.id)
          } catch {}
        }
      })
      return NextResponse.json(
        {
          status: 'working',
          sessionId: session.id,
          transaction: gwSettlement.transaction,
          verifyUrl: `/api/agent/research/verify?session=${session.id}`,
          message: 'Research started. Poll the session for the completed answer.',
        },
        {
          status: 202,
          headers: {
            'PAYMENT-RESPONSE': paymentResponseBase64,
            'X-PAYMENT-RESPONSE': paymentResponseBase64,
          },
        }
      )
    }

    const { agentResult, finalStatus } = await gwFinishResearch()

    // Anchor the stored result on Concordium after the response is sent.
    queueResearchAnchor(session.id)

    return NextResponse.json(
      {
        status: finalStatus,
        answer: agentResult.answer,
        citationsUsed: agentResult.citationsUsed,
        purchasedSources: agentResult.purchasedSources,
        transaction: gwSettlement.transaction,
        verifyUrl: `/api/agent/research/verify?session=${session.id}`,
      },
      {
        headers: {
          'PAYMENT-RESPONSE': paymentResponseBase64,
          'X-PAYMENT-RESPONSE': paymentResponseBase64,
        },
      }
    )
  } catch (err: any) {
    try {
      await supabase.from('research_sessions').update({ status: 'failed' }).eq('id', session.id)
    } catch {}
    return NextResponse.json({ error: err.message || 'Agent execution failed' }, { status: 500 })
  }
}
