import { useEffect, useState } from 'react'
import { getDriverPromotion, getToken } from './api'
import { fmtCents } from './utils'

// ---------------------------------------------------------------------------
// Promotion card (Pickup tab): the current weekday (Mon–Fri) or weekend
// (Sat–Sun) promotion period — tiers, completed count, progress to the
// next tier, acceptance rate (90% or above required) and no-shows — plus the
// most recent finished period's result. Fetches on mount and every 60 seconds. If the fetch
// fails the card simply does not show; it must never break the job list.
// ---------------------------------------------------------------------------

// '2026-12-12' → 'Sat 12 Dec' (en-GB). Parsed at UTC noon so the date
// never shifts with the phone's timezone.
function fmtPeriodDate(dateStr) {
  if (!dateStr) return ''
  const d = new Date(`${String(dateStr).slice(0, 10)}T12:00:00Z`)
  if (Number.isNaN(d.getTime())) return String(dateStr)
  return d.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
}

function periodRange(period) {
  if (!period) return ''
  const start = fmtPeriodDate(period.periodStart)
  const end = fmtPeriodDate(period.periodEnd)
  return end && end !== start ? `${start} – ${end}` : start
}

function periodName(period) {
  return period?.periodType === 'weekend' ? 'Weekend' : 'Weekday'
}

// One plain status line for the current period.
function statusLine(current, minAcceptanceRate = 90) {
  if (!current) return ''
  if (current.noShows > 0) {
    return 'Conditions not met — a no-show this period means no bonus this period.'
  }
  if (current.acceptanceRate < minAcceptanceRate) {
    return `Conditions not met — your acceptance rate is below ${minAcceptanceRate}%, so no bonus this period unless it recovers to ${minAcceptanceRate}% or above.`
  }
  if (current.bonusCents > 0) {
    const earned = `Bonus earned so far: ${fmtCents(current.bonusCents)}. It will be credited to your wallet after the period ends.`
    if (current.nextTier) {
      return `${earned} Complete ${current.nextTier.remaining} more order${current.nextTier.remaining === 1 ? '' : 's'} to reach ${fmtCents(current.nextTier.bonusCents)}.`
    }
    return earned
  }
  if (current.nextTier) {
    return `On track — complete ${current.nextTier.remaining} more order${current.nextTier.remaining === 1 ? '' : 's'} to earn ${fmtCents(current.nextTier.bonusCents)}.`
  }
  return 'On track.'
}

// Result line for the most recent finished period.
function lastPeriodLine(last, minAcceptanceRate = 90) {
  if (!last) return ''
  const head = `Last period (${periodName(last)} · ${periodRange(last)}): ${last.completed} completed`
  if (last.credited && last.bonusCents > 0) {
    return `${head} · bonus ${fmtCents(last.bonusCents)} credited to your wallet.`
  }
  if (last.bonusCents > 0) {
    return `${head} · bonus ${fmtCents(last.bonusCents)} will be credited to your wallet.`
  }
  if (last.tierBonusCents > 0 && last.noShows > 0 && last.acceptanceRate < minAcceptanceRate) {
    return `${head} · no bonus — there was a no-show and the acceptance rate was below ${minAcceptanceRate}%.`
  }
  if (last.tierBonusCents > 0 && last.noShows > 0) {
    return `${head} · no bonus — there was a no-show.`
  }
  if (last.tierBonusCents > 0 && last.acceptanceRate < minAcceptanceRate) {
    return `${head} · no bonus — the acceptance rate was below ${minAcceptanceRate}%.`
  }
  return `${head} · no bonus.`
}

export default function PromotionCard() {
  const [promo, setPromo] = useState(null)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const token = getToken()
        if (!token) return
        const data = await getDriverPromotion(token)
        if (!cancelled && data && data.current) setPromo(data)
      } catch {
        // Keep the last good data (or stay hidden); never break Pickup.
      }
    }
    load()
    const t = setInterval(load, 60000)
    return () => {
      cancelled = true
      clearInterval(t)
    }
  }, [])

  if (!promo || !promo.current) return null

  const current = promo.current
  const last = promo.last
  const tiers = current.tiers || promo.tiers || []
  const topTier = tiers.length ? tiers[tiers.length - 1] : null
  // Progress bar runs to the next tier, or full once the top tier is hit.
  const progressTarget = current.nextTier ? current.nextTier.orders : topTier?.orders || 0
  const progressPct = progressTarget > 0
    ? Math.min(100, Math.round((current.completed / progressTarget) * 100))
    : 0
  const showLast = Boolean(
    last && last.promoPeriod !== false
    && (last.credited || last.bonusCents > 0 || last.completed > 0),
  )
  const minAcceptanceRate = promo.minAcceptanceRate ?? 90
  const acceptanceOk = current.acceptanceRate >= minAcceptanceRate
  const acceptanceDisplay = Number.isInteger(current.acceptanceRate)
    ? `${current.acceptanceRate}%`
    : `${Number(current.acceptanceRate).toFixed(1)}%`

  return (
    <div className="rounded-2xl bg-white border border-gray-200 overflow-hidden">
      {/* Navy header band with orange accent */}
      <div className="px-4 py-3 text-white" style={{ background: '#0f2a4a' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="font-bold">{current.label || `${periodName(current)} Promotion`}</div>
          <span className="rounded-full bg-brand-600 px-2 py-0.5 text-[11px] font-bold shrink-0">
            {periodRange(current)}
          </span>
        </div>
        <div className="text-xs opacity-80 mt-0.5">
          Complete orders with acceptance rate 90% or above and 0 no-shows to earn the bonus. Highest tier only.
        </div>
      </div>

      <div className="p-4 space-y-3">
        {/* Tiers */}
        <div className="space-y-1">
          {tiers.map((tier) => {
            const reached = current.completed >= tier.orders
            return (
              <div
                key={tier.orders}
                className={`flex items-center justify-between rounded-lg px-3 py-1.5 text-sm ${
                  reached ? 'bg-brand-50 font-semibold text-brand-700' : 'bg-gray-50 text-gray-600'
                }`}
              >
                <span>
                  {tier.orders} completed orders
                  {reached ? ' ✓' : ''}
                </span>
                <span className="font-bold">{fmtCents(tier.bonusCents)}</span>
              </div>
            )
          })}
        </div>

        {/* Progress to next tier */}
        <div>
          <div className="flex items-center justify-between text-xs text-gray-500">
            <span>
              <span className="font-bold text-gray-900">{current.completed}</span> completed this period
            </span>
            <span>
              {current.nextTier
                ? `${current.nextTier.remaining} more to ${fmtCents(current.nextTier.bonusCents)}`
                : 'Top tier reached'}
            </span>
          </div>
          <div className="mt-1 h-2.5 rounded-full bg-gray-100 overflow-hidden">
            <div
              className="h-full rounded-full bg-brand-600 transition-all"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        {/* Conditions */}
        <div className="grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-lg bg-gray-50 px-3 py-2">
            <div className="text-xs text-gray-500">Acceptance rate</div>
            <div className={`font-bold ${acceptanceOk ? 'text-gray-900' : 'text-red-600'}`}>
              {acceptanceDisplay}
              <span className="text-xs font-normal text-gray-500"> (need {minAcceptanceRate}%+)</span>
            </div>
          </div>
          <div className="rounded-lg bg-gray-50 px-3 py-2">
            <div className="text-xs text-gray-500">No-shows</div>
            <div className={`font-bold ${current.noShows === 0 ? 'text-gray-900' : 'text-red-600'}`}>
              {current.noShows}
              <span className="text-xs font-normal text-gray-500"> (need 0)</span>
            </div>
          </div>
        </div>

        <div className="text-sm text-gray-700">{statusLine(current, minAcceptanceRate)}</div>
        <div className="text-xs text-gray-500">
          A no-show is a job you accepted and then cancelled. Your acceptance rate must be
          90% or above. The bonus is credited to your
          wallet automatically after the period ends.
        </div>

        {showLast && (
          <div className="border-t border-gray-100 pt-2 text-sm text-gray-600">
            {lastPeriodLine(last, minAcceptanceRate)}
          </div>
        )}
      </div>
    </div>
  )
}
