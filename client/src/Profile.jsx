import { useEffect, useState } from 'react'
import { deleteDriverAccount, getSupabaseSettings, getToken, saveDriverBank } from './api'
import PasswordField from './PasswordField'
import { ProfileDocuments } from './Documents'
import { ErrorBox, NoticeBox, inputCls, labelCls, primaryBtn } from './Auth'
import { SG_BANKS, fmtCents, vehicleLabel } from './utils'

// ---------------------------------------------------------------------------
// Profile tab: driver header, star rating, referral code, Diagnostics
// (four live checks), rows, view-only Driver details except bank details,
// "Request a profile change" via Message Admin, Delete my account.
// ---------------------------------------------------------------------------

export default function Profile({ driver, onSignOut, onOpenAdminChat, onGoHelp, onGoJobTypes }) {
  const [copied, setCopied] = useState(false)
  const [showBank, setShowBank] = useState(false)
  const [bankName, setBankName] = useState(driver?.bankName || '')
  const [bankAccount, setBankAccount] = useState(driver?.bankAccountNumber || '')
  const [bankHolder, setBankHolder] = useState(driver?.accountHolderName || '')
  const [bankError, setBankError] = useState('')
  const [bankNotice, setBankNotice] = useState('')
  const [bankBusy, setBankBusy] = useState(false)

  const [showDelete, setShowDelete] = useState(false)
  const [deletePassword, setDeletePassword] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)

  const [diag, setDiag] = useState({
    signedIn: true,
    supabase: null, // null = checking
    location: null,
    app: 'Driver app · standalone build',
  })

  // Four live checks: signed in, Supabase connection, location permission,
  // and the app build itself.
  useEffect(() => {
    let alive = true
    getSupabaseSettings()
      .then((d) => {
        if (alive) setDiag((x) => ({ ...x, supabase: Boolean(d?.connected) }))
      })
      .catch(() => {
        if (alive) setDiag((x) => ({ ...x, supabase: false }))
      })
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' })
        .then((r) => {
          if (alive) setDiag((x) => ({ ...x, location: r.state }))
        })
        .catch(() => {
          if (alive) setDiag((x) => ({ ...x, location: 'unknown' }))
        })
    } else {
      setDiag((x) => ({ ...x, location: navigator.geolocation ? 'unknown' : 'unavailable' }))
    }
    return () => {
      alive = false
    }
  }, [])

  const copyReferral = async () => {
    if (!driver?.referralCode) return
    try {
      await navigator.clipboard.writeText(driver.referralCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard unavailable; the code is shown on screen to copy manually.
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
    } catch (err) {
      setBankError(err.message)
    } finally {
      setBankBusy(false)
    }
  }

  const doDelete = async (e) => {
    e.preventDefault()
    setDeleteError('')
    if (!deletePassword) {
      setDeleteError('Enter your password to confirm deletion.')
      return
    }
    setDeleteBusy(true)
    try {
      await deleteDriverAccount(getToken(), deletePassword)
      onSignOut('Your account has been deleted.')
    } catch (err) {
      setDeleteError(err.message)
    } finally {
      setDeleteBusy(false)
    }
  }

  const rows = [
    { label: 'Diagnostics', onClick: null, note: 'See below' },
    { label: 'Refer friends', onClick: () => copyReferral(), note: 'Share your referral code' },
    { label: 'Sticker', onClick: null, note: 'Not available' },
    { label: 'Lalakit', onClick: null, note: 'Not available' },
    { label: 'Help Center', onClick: onGoHelp, note: '' },
    { label: 'Income Statistics', onClick: null, note: `${driver?.completedJobs ?? 0} completed jobs` },
  ]

  const diagRow = (label, state, okText, badText) => (
    <div className="flex justify-between text-sm py-1.5 border-b border-gray-100 last:border-0">
      <span className="text-gray-600">{label}</span>
      <span className="font-semibold">
        {state === null ? 'Checking…' : state === true || state === 'granted' ? okText : state === 'prompt' ? 'Not decided yet' : badText}
      </span>
    </div>
  )

  return (
    <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
      {/* Driver header */}
      <div className="rounded-2xl bg-white border border-gray-200 p-4 flex items-center gap-3">
        <div className="w-14 h-14 rounded-full bg-brand-600 text-white flex items-center justify-center text-xl font-bold shrink-0">
          {(driver?.fullName || 'D').trim().charAt(0).toUpperCase()}
        </div>
        <div className="min-w-0">
          <div className="font-bold text-lg truncate">
            {driver?.fullName || 'Driver'}
            {driver?.surname ? ` ${driver.surname}` : ''}
          </div>
          <div className="text-sm text-gray-500 truncate">
            {vehicleLabel(driver?.modeOfTransport)}
            {driver?.plateNumber ? ` · ${driver.plateNumber}` : ''} · {driver?.jobType || ''}
          </div>
          <div className="text-sm text-gray-500 truncate">{driver?.phone || ''}</div>
        </div>
      </div>

      {/* Star rating from finished jobs */}
      <div className="rounded-2xl bg-white border border-gray-200 p-4">
        <div className="flex items-center justify-between">
          <span className="font-bold">Your rating</span>
          <span className="font-bold text-lg">
            {driver?.rating !== null && driver?.rating !== undefined
              ? `★ ${Number(driver.rating).toFixed(1)}`
              : 'No ratings yet'}
          </span>
        </div>
        <div className="text-xs text-gray-500 mt-1">
          From finished jobs · {driver?.completedJobs ?? 0} completed
        </div>
      </div>

      {/* Referral code */}
      <div className="rounded-2xl bg-white border border-gray-200 p-4">
        <div className="text-xs font-bold text-gray-500">MY REFERRAL CODE</div>
        <div className="flex items-center justify-between mt-1">
          <span className="font-mono font-bold text-lg">
            {driver?.referralCode || 'Not assigned yet'}
          </span>
          <button
            type="button"
            onClick={copyReferral}
            disabled={!driver?.referralCode}
            className="rounded-lg bg-brand-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {copied ? 'Copied!' : 'Copy'}
          </button>
        </div>
        <p className="text-xs text-gray-500 mt-1">
          Share your code with new drivers — they enter it as "Referred By" when they sign up.
        </p>
      </div>

      {/* Diagnostics */}
      <div className="rounded-2xl bg-white border border-gray-200 p-4">
        <div className="font-bold mb-1">Diagnostics</div>
        {diagRow('Signed in', diag.signedIn, 'Yes', 'No')}
        {diagRow('Supabase connection', diag.supabase, 'Connected', 'Not connected')}
        {diagRow('Location permission', diag.location, 'Allowed', 'Off — distance filters will not apply')}
        <div className="flex justify-between text-sm py-1.5">
          <span className="text-gray-600">App</span>
          <span className="font-semibold">{diag.app}</span>
        </div>
      </div>

      {/* Rows */}
      <div className="rounded-2xl bg-white border border-gray-200 divide-y divide-gray-100">
        {rows.map((r) => (
          <button
            key={r.label}
            type="button"
            onClick={r.onClick || undefined}
            disabled={!r.onClick}
            className="w-full flex items-center justify-between px-4 py-3 text-left disabled:opacity-70"
          >
            <span className="text-sm font-semibold">{r.label}</span>
            <span className="text-xs text-gray-500">{r.note}{r.onClick ? ' ›' : ''}</span>
          </button>
        ))}
      </div>

      {/* Documents — upload/replace; admin views them in Staff */}
      <ProfileDocuments />

      {/* Driver details — view-only except bank details */}
      <div className="rounded-2xl bg-white border border-gray-200 p-4">
        <div className="flex items-center justify-between">
          <div className="font-bold">Driver details</div>
          <button
            type="button"
            onClick={onOpenAdminChat}
            className="text-sm font-semibold text-brand-600"
          >
            Request a profile change
          </button>
        </div>
        <div className="mt-2 space-y-1.5 text-sm">
          {[
            ['Full name', driver?.fullName],
            ['Surname', driver?.surname],
            ['Gender', driver?.gender],
            ['Date of birth', driver?.dateOfBirth],
            ['Email', driver?.email],
            ['Phone', driver?.phone],
            ['Home address', driver?.homeAddress],
            ['Postal code', driver?.postalCode],
            ['NRIC / ID', driver?.nricId],
            ['Referred By', driver?.referredBy],
            ['Mode of Transport', vehicleLabel(driver?.modeOfTransport)],
            ['Plate number', driver?.plateNumber],
            ['Qualified Driving Licences', (driver?.licences || []).join(', ')],
            ['Job Type', driver?.jobType],
          ].map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3">
              <span className="text-gray-500 shrink-0">{label}</span>
              <span className="font-medium text-right break-words">{value || '—'}</span>
            </div>
          ))}
        </div>
        <p className="text-xs text-gray-500 mt-2">
          These details are view-only here. To change them, use "Request a profile change"
          (Message Admin) — the admin updates your record.
        </p>

        {/* Bank details — saveable */}
        <div className="border-t border-gray-100 mt-3 pt-3">
          <div className="flex items-center justify-between">
            <span className="font-bold text-sm">Bank details</span>
            <button
              type="button"
              onClick={() => setShowBank((s) => !s)}
              className="text-sm font-semibold text-brand-600"
            >
              {showBank ? 'Hide' : 'Edit'}
            </button>
          </div>
          {!showBank ? (
            <div className="text-sm text-gray-600 mt-1">
              {driver?.bankName
                ? `${driver.bankName} ····${(driver.bankAccountNumber || '').slice(-4)}`
                : 'No bank details saved yet.'}
            </div>
          ) : (
            <form onSubmit={doSaveBank} className="space-y-3 mt-3">
              <ErrorBox error={bankError} />
              <NoticeBox notice={bankNotice} />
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
      </div>

      {/* My Job Types shortcut */}
      <button
        type="button"
        onClick={onGoJobTypes}
        className="w-full rounded-2xl bg-white border border-gray-200 p-4 text-left"
      >
        <div className="font-bold">My Job Types</div>
        <div className="text-sm text-gray-500 mt-0.5">Choose which vehicle jobs you see ›</div>
      </button>

      {/* Sign out + delete */}
      <div className="rounded-2xl bg-white border border-gray-200 p-4">
        <button
          type="button"
          onClick={() => onSignOut()}
          className="w-full rounded-lg border border-gray-300 bg-white py-2.5 text-sm font-semibold text-gray-700"
        >
          Sign out
        </button>
        <div className="mt-4 border-t border-gray-100 pt-4">
          <div className="font-bold text-red-700">Delete my account</div>
          <p className="text-sm text-gray-600 mt-1">
            This permanently deletes your account and signs you out. Your past orders stay in
            the records anonymised. Deletion is refused while a job is in progress or a payout
            is pending.
          </p>
          {!showDelete ? (
            <button
              type="button"
              onClick={() => setShowDelete(true)}
              className="mt-3 w-full rounded-lg bg-red-600 py-2.5 text-sm font-semibold text-white"
            >
              Delete my account
            </button>
          ) : (
            <form onSubmit={doDelete} className="mt-3 space-y-3">
              <ErrorBox error={deleteError} />
              <PasswordField
                label="Confirm with your password"
                value={deletePassword}
                onChange={setDeletePassword}
                placeholder="Your password"
                autoComplete="current-password"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={deleteBusy}
                  className="flex-1 rounded-lg bg-red-600 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {deleteBusy ? 'Deleting…' : 'Delete my account'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowDelete(false)
                    setDeletePassword('')
                    setDeleteError('')
                  }}
                  className="flex-1 rounded-lg border border-gray-300 py-2.5 text-sm font-semibold text-gray-700"
                >
                  Keep my account
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
