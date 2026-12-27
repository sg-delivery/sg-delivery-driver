import { useEffect, useMemo, useState } from 'react'
import {
  getDriverStatements,
  getDriverWallet,
  getToken,
  listWithdrawals,
  normWallet,
  normWithdrawal,
  requestWithdrawal,
  saveDriverBank,
} from './api'
import { ErrorBox, inputCls, labelCls, primaryBtn, secondaryBtn } from './Auth'
import {
  cpfCohortLabel,
  cpfThresholdLabel,
  fmtCents,
  fmtPercent,
  formatDate,
  SG_BANKS,
} from './utils'

// ---------------------------------------------------------------------------
// Statement periods: Daily / Weekly / Monthly.
// Weeks are Mon–Sun for the last 90 days; the current week is IN PROGRESS.
// ---------------------------------------------------------------------------

function startOfWeekMonday(d) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const day = (x.getDay() + 6) % 7 // Monday = 0
  x.setDate(x.getDate() - day)
  return x
}

function isoDay(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function buildPeriods() {
  const now = new Date()
  const days = []
  for (let i = 0; i < 14; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    days.push({ id: `daily:${isoDay(d)}`, label: formatDate(d), start: isoDay(d), end: isoDay(d), kind: 'daily' })
  }
  const weeks = []
  const firstMonday = startOfWeekMonday(new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000))
  let monday = startOfWeekMonday(now)
  const currentWeekStart = isoDay(monday)
  while (monday >= firstMonday) {
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6)
    const start = isoDay(monday)
    const end = isoDay(sunday > now ? now : sunday)
    weeks.push({
      id: `weekly:${start}`,
      label: `${formatDate(monday)} – ${formatDate(sunday)}`,
      start,
      end,
      kind: 'weekly',
      inProgress: start === currentWeekStart,
    })
    monday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7)
  }
  const months = []
  for (let i = 0; i < 6; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 0)
    const label = d.toLocaleDateString('en-SG', { month: 'long', year: 'numeric' })
    months.push({
      id: `monthly:${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      label,
      start: isoDay(d),
      end: isoDay(end > now ? now : end),
      kind: 'monthly',
      inProgress: i === 0,
    })
  }
  return { days, weeks, months }
}

function normStatement(d, period) {
  if (!d) return null
  const s = d.statement ?? d
  const cents = (v) => (v === null || v === undefined ? null : Number(v))
  return {
    period: period?.label || '',
    incomeCents: cents(s.income_cents ?? s.incomeCents ?? s.driverShareCents ?? s.driver_share_cents ?? s.payoutCents ?? s.gross_cents ?? s.grossCents),
    totalFaresCents: cents(s.total_fares_cents ?? s.totalFaresCents ?? s.grossFaresCents ?? s.gross_fares_cents ?? s.gross_cents ?? s.grossCents),
    completedJobs: s.completed_jobs ?? s.completedJobs ?? null,
    platformFeeCents: cents(s.platform_fee_cents ?? s.platformFeeCents ?? s.platformCents ?? s.platform_cents ?? s.platform_take_cents ?? s.platformTakeCents),
    subagentShareCents: cents(s.subagent_share_cents ?? s.subagentShareCents ?? s.subagentCents ?? s.subagent_cents),
    adminKeepsCents: cents(s.admin_keeps_cents ?? s.adminKeepsCents ?? s.adminCents ?? s.admin_cents),
    payoutCents: cents(s.payout_cents ?? s.payoutCents ?? s.net_cents ?? s.netCents),
    totalPaymentCents: cents(s.total_payment_cents ?? s.totalPaymentCents),
    cpfRate: s.cpf_rate ?? s.cpfRate ?? null,
    cpfCents: cents(s.cpf_cents ?? s.cpfCents ?? s.cpfWithheldCents ?? s.cpf_withheld_cents ?? s.withheld_cpf_cents ?? s.withheldCpfCents),
    // Server CPF detail (server/cpf.js). Null on an older server —
    // the UI then says the estimate is unavailable, never a local rate.
    cpf: s.cpf ?? null,
    cpfLabel: s.cpfLabel ?? s.cpf_label ?? '',
    cpfIsEstimate: s.cpfIsEstimate ?? s.cpf_is_estimate ?? false,
    erpCents: cents(s.erpCents ?? s.erp_cents),
    bonusCents: cents(s.bonusCents ?? s.bonus_cents),
    grossEarningsCents: cents(s.grossEarningsCents ?? s.gross_earnings_cents),
    cashCollectedCents: cents(s.cashCollectedCents ?? s.cash_collected_cents),
    deductions: Array.isArray(s.deductions) ? s.deductions : [],
    activity: Array.isArray(s.activity) ? s.activity : Array.isArray(s.jobs) ? s.jobs : Array.isArray(d.activity) ? d.activity : [],
  }
}

function DetailRow({ label, value, bold }) {
  return (
    <div className="flex justify-between text-sm">
      <span className="text-gray-500">{label}</span>
      <span className={bold ? 'font-bold' : 'font-semibold'}>{value}</span>
    </div>
  )
}

// Server-computed platform-worker CPF for one calendar month. Shows
// gross -> FEDA -> net earnings -> worker/operator/total with rates.
// Honest fallbacks: no server detail, or date of birth not on file.
function CpfBreakdown({ cpf, label }) {
  if (!cpf) {
    return (
      <div className="rounded-2xl bg-white border border-gray-200 p-4 space-y-2">
        <div className="font-bold">CPF</div>
        <p className="text-sm text-gray-500">
          CPF estimate is not available from the server yet.
        </p>
      </div>
    )
  }
  if (!cpf.available) {
    return (
      <div className="rounded-2xl bg-white border border-gray-200 p-4 space-y-2">
        <div className="font-bold">CPF</div>
        <p className="text-sm text-gray-500">
          Your date of birth is not on file, so CPF cannot be computed.
          Please tell our staff so they can update your profile.
        </p>
      </div>
    )
  }
  const money = (v) => (v === null || v === undefined ? '—' : fmtCents(v))
  return (
    <div className="rounded-2xl bg-white border border-gray-200 p-4 space-y-2">
      <div className="font-bold">{label || 'CPF'}</div>
      <div className="text-xs text-gray-500">
        {cpfCohortLabel(cpf.cohort)}
        {cpf.ageBand ? ` · Age ${cpf.ageBand}` : ''}
        {cpf.monthKey ? ` · ${cpf.monthKey}` : ''}
      </div>
      <DetailRow label="Gross earnings (driver share + ERP + bonuses)" value={money(cpf.grossCents)} />
      <DetailRow label="Less FEDA (fixed expense deduction)" value={cpf.fedaCents != null ? `−${fmtCents(cpf.fedaCents)}` : '—'} />
      <DetailRow label="Net earnings" value={money(cpf.netEarningsCents)} />
      {cpf.ceilingApplied && (
        <DetailRow label="Net earnings after S$102,000 annual ceiling" value={money(cpf.cappedNetEarningsCents)} />
      )}
      <DetailRow
        label={`Worker CPF share · ${fmtPercent(cpf.workerPercent)}`}
        value={money(cpf.workerCents)}
      />
      <DetailRow
        label={`Operator CPF share · ${fmtPercent(cpf.operatorPercent)}`}
        value={money(cpf.operatorCents)}
      />
      <DetailRow
        label={`Total CPF · ${fmtPercent(cpf.totalPercent)}`}
        value={money(cpf.totalCents)}
        bold
      />
      {cpf.cashCollectedCents != null && (
        <DetailRow label="Cash collected this month" value={money(cpf.cashCollectedCents)} />
      )}
      {cpfThresholdLabel(cpf.thresholdBand) && (
        <p className="text-xs text-gray-500">{cpfThresholdLabel(cpf.thresholdBand)}.</p>
      )}
      <p className="text-xs text-gray-500">
        Estimate — the worker share is held back from wallet withdrawals.
        No money is sent to CPF Board by this app yet.
        Cash and card earnings both count; cash already collected does not
        reduce CPF.
      </p>
    </div>
  )
}

function StatementDetail({ period, driver, onBack }) {
  const [stmt, setStmt] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    setLoading(true)
    // The server accepts the period as a "kind:date" string id
    // ("daily:2026-12-01", "weekly:2026-11-30", "monthly:2026-11")
    // as well as the bare {period, date} form.
    getDriverStatements(getToken(), period.id)
      .then((d) => {
        if (alive) setStmt(normStatement(d, period))
      })
      .catch((err) => {
        if (alive) setError(err.message)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [period])


  return (
    <div className="space-y-3">
      <button type="button" onClick={onBack} className="text-sm font-semibold text-brand-600">
        ‹ Back to statements
      </button>
      <h2 className="text-lg font-bold">
        {period.label}
        {period.inProgress && (
          <span className="ml-2 rounded-full bg-amber-100 text-amber-800 px-2 py-0.5 text-[11px] font-bold">
            IN PROGRESS
          </span>
        )}
      </h2>
      {loading && <div className="text-sm text-gray-500">Loading statement…</div>}
      {error && <ErrorBox error={error} />}
      {!loading && !error && stmt && (
        <>
          <div className="rounded-2xl bg-white border border-gray-200 p-4 space-y-2">
            <div className="font-bold">Income breakdown</div>
            <div className="flex justify-between text-sm">
              <span className="text-gray-500">Total fares</span>
              <span className="font-semibold">
                {stmt.totalFaresCents !== null ? fmtCents(stmt.totalFaresCents) : 'S$0.00'}
              </span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-gray-500">Completed jobs</span>
              <span className="font-semibold">
                {stmt.completedJobs !== null ? stmt.completedJobs : 'Not tracked'}
              </span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-gray-500">Driver share (85% − S$0.50 per job)</span>
              <span className="font-semibold">
                {stmt.incomeCents !== null ? fmtCents(stmt.incomeCents) : 'S$0.00'}
              </span>
            </div>
            {stmt.erpCents !== null && stmt.erpCents > 0 && (
              <DetailRow label="ERP (100% to driver)" value={fmtCents(stmt.erpCents)} />
            )}
            {stmt.bonusCents !== null && stmt.bonusCents > 0 && (
              <DetailRow label="Promotion bonuses" value={fmtCents(stmt.bonusCents)} />
            )}
            {stmt.grossEarningsCents !== null && (
              <DetailRow label="Gross earnings" value={fmtCents(stmt.grossEarningsCents)} bold />
            )}
            {stmt.cashCollectedCents !== null && (
              <DetailRow label="Cash collected in this period" value={fmtCents(stmt.cashCollectedCents)} />
            )}
          </div>

          <div className="rounded-2xl bg-white border border-gray-200 p-4 space-y-2">
            <div className="font-bold">Deductions and adjustments</div>
            <div className="flex justify-between text-sm">
              <span className="text-gray-500">Platform take (15% + S$0.50 per job)</span>
              <span className="font-semibold">
                {stmt.platformFeeCents !== null ? `−${fmtCents(stmt.platformFeeCents)}` : 'S$0.00'}
              </span>
            </div>
            {stmt.subagentShareCents !== null && stmt.subagentShareCents > 0 && (
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Subagent share (5%)</span>
                <span className="font-semibold">−{fmtCents(stmt.subagentShareCents)}</span>
              </div>
            )}
            {stmt.deductions.map((d, i) => (
              <div key={i} className="flex justify-between text-sm">
                <span className="text-gray-500">{d.label || d.name || 'Adjustment'}</span>
                <span className="font-semibold">{fmtCents(d.amount_cents ?? d.amountCents ?? 0)}</span>
              </div>
            ))}
            <div className="flex justify-between text-sm border-t border-gray-100 pt-2">
              <span className="text-gray-500">
                {period.kind === 'monthly'
                  ? 'Gross earnings minus worker CPF share'
                  : 'Gross earnings for this period'}
              </span>
              <span className="font-bold">
                {fmtCents(stmt.totalPaymentCents ?? stmt.payoutCents ?? 0)}
              </span>
            </div>
            {period.kind !== 'monthly' && (
              <p className="text-xs text-gray-500">
                CPF is calculated monthly, so it is shown month-to-date below
                and is not deducted from this {period.kind === 'daily' ? 'day' : 'week'}.
              </p>
            )}
          </div>

          <CpfBreakdown cpf={stmt.cpf} label={stmt.cpfLabel || 'CPF'} />

          <div className="rounded-2xl bg-white border border-gray-200 p-4">
            <div className="font-bold mb-2">Activity</div>
            {stmt.activity.length === 0 ? (
              <div className="text-sm text-gray-500">No activity in this period.</div>
            ) : (
              <div className="space-y-2">
                {stmt.activity.map((a, i) => (
                  <div key={i} className="flex justify-between text-sm">
                    <span className="text-gray-700">
                      {a.label || a.description || a.sg_number || a.sgNumber || 'Order'}
                    </span>
                    <span className="font-semibold">
                      {fmtCents(a.amount_cents ?? a.amountCents ?? a.fare_cents ?? a.fareCents ?? 0)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Wallet tab.
// ---------------------------------------------------------------------------

export default function Wallet({ driver, onDriverChanged }) {
  const [wallet, setWallet] = useState(null)
  const [withdrawals, setWithdrawals] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [tab, setTab] = useState('activity') // activity | statements
  const [periodKind, setPeriodKind] = useState('weekly')
  const [openPeriod, setOpenPeriod] = useState(null)
  const [cashOut, setCashOut] = useState(false)
  const [amount, setAmount] = useState('')
  const [cashError, setCashError] = useState('')
  const [cashNotice, setCashNotice] = useState('')
  const [cashBusy, setCashBusy] = useState(false)
  const [showBank, setShowBank] = useState(false)
  const [bankName, setBankName] = useState(driver?.bankName || '')
  const [bankAccount, setBankAccount] = useState(driver?.bankAccountNumber || '')
  const [bankHolder, setBankHolder] = useState(driver?.accountHolderName || '')
  const [bankError, setBankError] = useState('')
  const [bankNotice, setBankNotice] = useState('')
  const [bankBusy, setBankBusy] = useState(false)
  const [showDetails, setShowDetails] = useState(false)

  const periods = useMemo(buildPeriods, [])

  const load = async () => {
    setError('')
    try {
      const w = await getDriverWallet(getToken())
      setWallet(normWallet(w))
      const wd = await listWithdrawals(getToken())
      const raw = Array.isArray(wd.withdrawals) ? wd.withdrawals : Array.isArray(wd) ? wd : []
      setWithdrawals(raw.map(normWithdrawal).filter(Boolean))
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const doCashOut = async (e) => {
    e.preventDefault()
    setCashError('')
    setCashNotice('')
    const cents = Math.round(Number(amount) * 100)
    if (!Number.isFinite(cents) || cents <= 0) {
      setCashError('Enter an amount to withdraw.')
      return
    }
    if (wallet && cents > wallet.withdrawableCents) {
      setCashError(
        wallet.cpfReserveCents === null || wallet.cpfReserveCents === undefined
          ? 'Withdrawals are blocked because your date of birth is not on file, so your CPF reserve cannot be computed. Please tell our staff.'
          : `You can withdraw up to ${fmtCents(wallet.withdrawableCents)}. ${fmtCents(wallet.cpfBlockedCents ?? wallet.cpfReserveCents)} is held back for your CPF reserve and cannot be withdrawn.`,
      )
      return
    }
    if (!driver?.bankName || !driver?.bankAccountNumber) {
      setCashError('Save your bank details first — withdrawals go to your saved Singapore bank.')
      return
    }
    setCashBusy(true)
    try {
      await requestWithdrawal(getToken(), cents)
      setCashNotice(`Withdrawal of ${fmtCents(cents)} requested. It will show as Pending until the admin approves it.`)
      setAmount('')
      setCashOut(false)
      await load()
    } catch (err) {
      setCashError(err.message)
    } finally {
      setCashBusy(false)
    }
  }

  const doSaveBank = async (e) => {
    e.preventDefault()
    setBankError('')
    setBankNotice('')
    if (!bankName || !bankAccount.trim()) {
      setBankError('Choose your bank and enter your account number.')
      return
    }
    setBankBusy(true)
    try {
      await saveDriverBank(getToken(), bankName, bankAccount.trim(), bankHolder.trim() || undefined)
      setBankNotice('Bank details saved.')
      onDriverChanged?.()
    } catch (err) {
      setBankError(err.message)
    } finally {
      setBankBusy(false)
    }
  }

  const periodList = periodKind === 'daily' ? periods.days : periodKind === 'weekly' ? periods.weeks : periods.months

  return (
    <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
      <h1 className="text-lg font-bold">Wallet</h1>
      {error && <ErrorBox error={error} />}
      {loading && <div className="text-sm text-gray-500">Loading wallet…</div>}

      {/* Balance card — AVAILABLE balance, not gross fares */}
      <div className="rounded-2xl bg-brand-600 text-white p-5">
        <div className="text-sm opacity-80">Available balance</div>
        <div className="text-3xl font-bold mt-1">
          {wallet ? fmtCents(wallet.availableCents) : 'S$0.00'}
        </div>
        <div className="text-xs opacity-80 mt-1">
          Earnings after the 15% + S$0.50 platform share per job, minus pending and paid
          withdrawals.
          {wallet && wallet.cpfReserveCents !== null && wallet.cpfReserveCents !== undefined ? (
            <> CPF reserve {fmtCents(wallet.cpfBlockedCents ?? wallet.cpfReserveCents)} is
            held back — you can withdraw up to {fmtCents(wallet.withdrawableCents)}.</>
          ) : wallet ? (
            <> Withdrawals are blocked until your date of birth is on file for CPF.</>
          ) : null}
        </div>
        <div className="flex gap-2 mt-4">
          <button
            type="button"
            onClick={() => setShowDetails((s) => !s)}
            className="flex-1 rounded-lg bg-white/15 py-2.5 text-sm font-semibold"
          >
            Balance details
          </button>
          <button
            type="button"
            onClick={() => setCashOut((s) => !s)}
            disabled={!wallet || wallet.withdrawableCents <= 0}
            className="flex-1 rounded-lg bg-white py-2.5 text-sm font-semibold text-brand-700 disabled:opacity-50"
          >
            Cash out
          </button>
        </div>
      </div>

      {showDetails && wallet && (
        <div className="rounded-2xl bg-white border border-gray-200 p-4 space-y-2 text-sm">
          <div className="font-bold">Balance details</div>
          <div className="flex justify-between">
            <span className="text-gray-500">Total fares</span>
            <span className="font-semibold">{fmtCents(wallet.totalFaresCents)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">Completed jobs</span>
            <span className="font-semibold">{wallet.completedJobs}</span>
          </div>
          {wallet.bonusCents > 0 && (
            <div className="flex justify-between">
              <span className="text-gray-500">Promotion bonuses</span>
              <span className="font-semibold">{fmtCents(wallet.bonusCents)}</span>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-gray-500">Available balance</span>
            <span className="font-semibold">{fmtCents(wallet.availableCents)}</span>
          </div>
          {wallet.cashCollectedCents !== null && wallet.cashCollectedCents !== undefined && (
            <div className="flex justify-between">
              <span className="text-gray-500">Cash collected (all time)</span>
              <span className="font-semibold">{fmtCents(wallet.cashCollectedCents)}</span>
            </div>
          )}
          {wallet.cpf ? (
            <>
              <div className="flex justify-between">
                <span className="text-gray-500">
                  CPF reserve estimate (last + this month, worker share)
                </span>
                <span className="font-semibold">
                  {wallet.cpfReserveCents !== null && wallet.cpfReserveCents !== undefined
                    ? fmtCents(wallet.cpfReserveCents)
                    : 'Not available'}
                </span>
              </div>
              {wallet.availableAfterCpfCents !== null && wallet.availableAfterCpfCents !== undefined && (
                <div className="flex justify-between">
                  <span className="text-gray-500">Available after CPF reserve</span>
                  <span className="font-semibold">{fmtCents(wallet.availableAfterCpfCents)}</span>
                </div>
              )}
              <p className="text-xs text-gray-500">
                The CPF reserve (worker share, last + this month) is held back
                from withdrawals — you can withdraw up to the amount after the
                CPF reserve. No money is sent to CPF Board by this app yet.
              </p>
            </>
          ) : (
            <p className="text-xs text-gray-500">
              CPF estimate is not available from the server yet.
            </p>
          )}
        </div>
      )}

      {showDetails && wallet && wallet.cpf && (
        <CpfBreakdown
          cpf={wallet.cpf.currentMonth}
          label="CPF this month (estimate)"
        />
      )}

      {cashOut && (
        <form onSubmit={doCashOut} className="rounded-2xl bg-white border border-gray-200 p-4 space-y-3">
          <div className="font-bold">Cash out</div>
          <p className="text-sm text-gray-600">
            Withdraw to your saved bank: {driver?.bankName || '—'}
            {driver?.bankAccountNumber ? ` ····${driver.bankAccountNumber.slice(-4)}` : ' (no bank saved yet)'}
          </p>
          {wallet && (
            <p className="text-xs text-gray-500">
              {wallet.cpfReserveCents !== null && wallet.cpfReserveCents !== undefined
                ? `CPF reserve held back ${fmtCents(wallet.cpfBlockedCents ?? wallet.cpfReserveCents)} · you can withdraw up to ${fmtCents(wallet.withdrawableCents)}.`
                : 'Withdrawals are blocked because your date of birth is not on file, so your CPF reserve cannot be computed. Please tell our staff.'}
            </p>
          )}
          <ErrorBox error={cashError} />
          {cashNotice && <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">{cashNotice}</div>}
          <div>
            <label className={labelCls}>Amount (S$)</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              className={inputCls}
            />
          </div>
          <button type="submit" disabled={cashBusy} className={primaryBtn}>
            {cashBusy ? 'Requesting…' : 'Request withdrawal'}
          </button>
        </form>
      )}

      {/* Deposit / Under review / Top up — no live top-up in the driver app */}
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-2xl bg-white border border-gray-200 p-3 text-center">
          <div className="text-xs text-gray-500">Deposit</div>
          <div className="font-bold text-sm mt-0.5">S$0.00</div>
        </div>
        <div className="rounded-2xl bg-white border border-gray-200 p-3 text-center">
          <div className="text-xs text-gray-500">Under review</div>
          <div className="font-bold text-sm mt-0.5">S$0.00</div>
        </div>
        <div className="rounded-2xl bg-white border border-gray-200 p-3 text-center">
          <div className="text-xs text-gray-500">Top up</div>
          <div className="font-bold text-sm mt-0.5">Not available</div>
        </div>
      </div>

      {/* Bank details */}
      <div className="rounded-2xl bg-white border border-gray-200 p-4">
        <div className="flex items-center justify-between">
          <div className="font-bold">Bank details</div>
          <button type="button" onClick={() => setShowBank((s) => !s)} className="text-sm font-semibold text-brand-600">
            {showBank ? 'Hide' : 'Edit'}
          </button>
        </div>
        {!showBank ? (
          <div className="text-sm text-gray-600 mt-1">
            {driver?.bankName ? `${driver.bankName} ····${(driver.bankAccountNumber || '').slice(-4)}` : 'No bank details saved yet.'}
          </div>
        ) : (
          <form onSubmit={doSaveBank} className="space-y-3 mt-3">
            <ErrorBox error={bankError} />
            {bankNotice && <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">{bankNotice}</div>}
            <div>
              <label className={labelCls}>Bank name</label>
              <select value={bankName} onChange={(e) => setBankName(e.target.value)} className={inputCls}>
                <option value="">Select bank</option>
                {SG_BANKS.map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Bank account number</label>
              <input type="text" inputMode="numeric" value={bankAccount} onChange={(e) => setBankAccount(e.target.value)} placeholder="Bank account number" className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Account holder name</label>
              <input type="text" value={bankHolder} onChange={(e) => setBankHolder(e.target.value)} placeholder="Account holder name" className={inputCls} />
            </div>
            <button type="submit" disabled={bankBusy} className={primaryBtn}>
              {bankBusy ? 'Saving…' : 'Save bank details'}
            </button>
          </form>
        )}
      </div>

      {/* Earnings slip */}
      <div className="rounded-2xl bg-white border border-gray-200 p-4">
        <div className="font-bold">Earnings slip</div>
        <div className="text-sm text-gray-600 mt-1">
          {wallet
            ? `${wallet.completedJobs} completed job${wallet.completedJobs === 1 ? '' : 's'} · Total fares ${fmtCents(wallet.totalFaresCents)} · Available ${fmtCents(wallet.availableCents)}`
            : 'No earnings yet.'}
        </div>
      </div>

      {/* Payments row → ACTIVITY / STATEMENTS */}
      <div className="rounded-2xl bg-white border border-gray-200 p-4">
        <div className="flex items-center justify-between">
          <div className="font-bold">Payments</div>
          <button type="button" onClick={load} className="text-sm font-semibold text-brand-600">
            Refresh
          </button>
        </div>
        <div className="grid grid-cols-2 gap-1 rounded-xl bg-gray-200 p-1 mt-3">
          {[
            { key: 'activity', label: 'Activity' },
            { key: 'statements', label: 'Statements' },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => { setTab(t.key); setOpenPeriod(null) }}
              className={`rounded-lg py-2 text-xs font-bold ${
                tab === t.key ? 'bg-white text-gray-900 shadow' : 'text-gray-600'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'activity' && (
          <div className="mt-3 space-y-2">
            {withdrawals.length === 0 && (
              <div className="text-sm text-gray-500">No withdrawals yet.</div>
            )}
            {withdrawals.map((w) => (
              <div key={w.id} className="flex justify-between items-center border-b border-gray-100 pb-2 text-sm">
                <div>
                  <div className="font-semibold">Withdrawal · {w.bankName || 'Bank'}</div>
                  <div className="text-xs text-gray-500">
                    {w.createdAt ? formatDate(w.createdAt) : ''} · {w.status || '—'}
                  </div>
                </div>
                <div className="font-bold">−{fmtCents(w.amountCents)}</div>
              </div>
            ))}
          </div>
        )}

        {tab === 'statements' && !openPeriod && (
          <div className="mt-3 space-y-2">
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-gray-200 p-1">
              {[
                { key: 'daily', label: 'Daily' },
                { key: 'weekly', label: 'Weekly' },
                { key: 'monthly', label: 'Monthly' },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setPeriodKind(t.key)}
                  className={`rounded-lg py-2 text-xs font-bold ${
                    periodKind === t.key ? 'bg-white text-gray-900 shadow' : 'text-gray-600'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
            {periodList.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setOpenPeriod(p)}
                className="w-full flex items-center justify-between rounded-xl border border-gray-200 px-3 py-2.5 text-left hover:bg-gray-50"
              >
                <span className="text-sm font-semibold">{p.label}</span>
                {p.inProgress ? (
                  <span className="rounded-full bg-amber-100 text-amber-800 px-2 py-0.5 text-[11px] font-bold">
                    IN PROGRESS
                  </span>
                ) : (
                  <span className="text-gray-400">›</span>
                )}
              </button>
            ))}
          </div>
        )}

        {tab === 'statements' && openPeriod && (
          <div className="mt-3">
            <StatementDetail period={openPeriod} driver={driver} onBack={() => setOpenPeriod(null)} />
          </div>
        )}
      </div>
    </div>
  )
}
