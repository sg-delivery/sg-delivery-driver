import { useEffect, useState } from 'react'
import PasswordField from './PasswordField'
import { SignupDocumentFields } from './Documents'
import AddressField from './AddressField'
import { getSupabaseSettings, saveSupabaseKey } from './api'
import { SG_BANKS, VEHICLES, normalizeLoginId, loginIdError } from './utils'

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

export function ErrorBox({ error }) {
  if (!error) return null
  return (
    <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
      {error}
    </div>
  )
}

export function NoticeBox({ notice }) {
  if (!notice) return null
  return (
    <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">
      {notice}
    </div>
  )
}

export const inputCls =
  'w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:bg-gray-100'
export const primaryBtn =
  'w-full rounded-lg bg-brand-600 py-3 text-base font-semibold text-white hover:bg-brand-700 disabled:opacity-50'
export const secondaryBtn =
  'w-full rounded-lg border border-gray-300 bg-white py-3 text-base font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50'
export const labelCls = 'block text-xs font-semibold text-gray-700 mb-1'

// Official-style Singpass button (Singpass Button Design Specification,
// white-with-outline default variant): white #FFFFFF background, grey
// #AAABAD border, black #141414 label, Poppins/sans-serif bold 16px,
// minimum 44px height on mobile, 16px horizontal padding, approved label
// "Sign up with Singpass". No logo asset is bundled, so the wordmark is
// set in bold text rather than a recreated logo image; swap in the
// official Singpass button asset from the developer docs when available.
export function SingpassButton({ onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Sign up with Sing-pass"
      className="w-full rounded-lg hover:bg-[#F5F5F7]"
      style={{
        minHeight: 44,
        padding: '10px 16px',
        backgroundColor: '#FFFFFF',
        border: '1px solid #AAABAD',
        color: '#141414',
        fontFamily: "'Poppins', ui-sans-serif, system-ui, sans-serif",
        fontWeight: 700,
        fontSize: 16,
        lineHeight: 1.25,
      }}
    >
      Sign up with <span aria-hidden="true">Singpass</span>
    </button>
  )
}

const MYINFO_ERROR =
  'We could not retrieve your Myinfo data. Please try again, or sign up manually using the form.'

// ---------------------------------------------------------------------------
// Sign-in presentation for the forgot-password and sign-up screens:
// vertical gradient (deep navy #071426 at the top flowing into sky blue
// #87cefa at the bottom), a brand header ("SG DELIVERY" in gold with a
// thin orange band above it), and the form wrapped in a white rounded card
// with a soft shadow. Fixed full-height panel while signed out — the page
// itself cannot scroll, bounce or slide; only the form area inside scrolls,
// and only when a form is taller than the screen.
// The LOGIN screen no longer uses this shell — it has its own Lalamove-style
// layout (illustration header, white page) defined in LoginScreen below.
// Regular sizes: the whole login form fits one phone screen.
// ---------------------------------------------------------------------------

function AuthShell({ children }) {
  return (
    <div
      className="h-[100dvh] overflow-hidden flex flex-col items-center"
      style={{ background: 'linear-gradient(180deg, #071426 0%, #0f2a4a 45%, #87cefa 100%)' }}
    >
      <div className="w-full h-1.5 shrink-0" style={{ backgroundColor: '#ff6b35' }} />
      <div className="w-full max-w-md shrink-0 px-5 pt-5 pb-4 text-center">
        <div
          className="text-2xl font-extrabold tracking-wide"
          style={{ color: '#e6b93d' }}
        >
          SG DELIVERY
        </div>
        <div className="text-sm text-white mt-1">Delivery driver app</div>
      </div>
      <div className="w-full max-w-md flex-1 min-h-0 flex flex-col px-5 pb-6 overflow-y-auto nice-scroll">
        <div className="flex-1 flex flex-col rounded-2xl bg-white px-5 py-6 shadow-[0_10px_30px_rgba(0,0,0,0.35)]">
          {children}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

const PRIVACY_POLICY_URL =
  'https://muse.ai/s/sg-delivery-privacy-policy-sr6xxvxaxutxd0m/GZrYVdnH_l_nsmV48cMD_OvClg-mSRKuKB0J-SyrvAQ'

export function LoginScreen({ onLogin, onGoSignup, onGoForgot, notice }) {
  const [loginId, setLoginId] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!loginId.trim() || !password) {
      setError('Enter your phone number or email and your password.')
      return
    }
    const idError = loginIdError(loginId)
    if (idError) {
      setError(idError)
      return
    }
    setBusy(true)
    try {
      await onLogin(normalizeLoginId(loginId), password)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  // Lalamove-style login: white page, big driver illustration header
  // (original artwork in client/public/driver-login-art.png — portrait with
  // empty white space at the bottom, so the header is a fixed-height
  // container with object-fit cover, positioned on the middle band:
  // skyline + van + scooter + driver, so no empty white area shows),
  // orange Log in button, orange-outlined Sign up button, and a
  // Terms & Conditions • Privacy Policy footer. Only the login screen
  // changes — forgot-password and sign-up keep the navy-gradient AuthShell.
  // Login logic, validation and all field text are unchanged.
  return (
    <div className="min-h-[100dvh] bg-white flex flex-col">
      {/* Illustration header */}
      <div className="relative w-full shrink-0 overflow-hidden" style={{ height: 340 }}>
        <img
          src="/driver-login-art.png"
          alt="SG Delivery driver with van and scooter"
          className="w-full h-full object-cover"
          style={{ objectPosition: '50% 42%' }}
        />
        <div
          className="absolute top-4 left-5 text-2xl font-extrabold tracking-wide"
          style={{ color: '#ea580c', textShadow: '0 1px 3px rgba(255,255,255,0.9)' }}
        >
          SG DELIVERY
        </div>
      </div>

      <div className="w-full max-w-md mx-auto flex-1 flex flex-col px-5 pt-5 pb-6">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Driver</h1>
        <p className="text-sm text-gray-700 mb-6">Who is logging in? Sign in to start earning.</p>
        <form onSubmit={submit} className="space-y-4">
          <NoticeBox notice={notice} />
          <ErrorBox error={error} />
          <div>
            <label className={labelCls}>Phone number or email</label>
            <input
              type="text"
              value={loginId}
              onChange={(e) => setLoginId(e.target.value)}
              placeholder="Phone number or email"
              autoComplete="username"
              className={inputCls}
            />
            <p className="mt-1 text-xs text-gray-600">
              Use your 8-digit SG mobile number (with or without +65) or the email on your
              account.
            </p>
          </div>
          <PasswordField
            label="Password"
            value={password}
            onChange={setPassword}
            placeholder="Password"
            autoComplete="current-password"
          />
          <button
            type="button"
            onClick={onGoForgot}
            className="text-sm font-medium text-brand-700 hover:text-brand-600"
          >
            Forgot password?
          </button>
          <button type="submit" disabled={busy} className={primaryBtn}>
            {busy ? 'Logging in…' : 'Log in'}
          </button>
          <button
            type="button"
            onClick={onGoSignup}
            className="w-full rounded-lg border-2 border-brand-600 bg-white py-3 text-base font-semibold text-brand-700 hover:bg-brand-50"
          >
            Sign up new driver
          </button>
        </form>
        <div className="flex-1" />
        <p className="mt-6 text-center text-sm text-gray-500">
          Terms &amp; Conditions •{' '}
          <a
            href={PRIVACY_POLICY_URL}
            target="_blank"
            rel="noreferrer"
            className="text-gray-500 underline"
          >
            Privacy Policy
          </a>
        </p>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Sign-up — Lalamove-style stepped multi-section form:
// 1 Personal details, 2 Vehicle, 3 Bank, 4 Password.
// All fields start EMPTY with plain placeholders; never prefilled.
// "Sign up with Singpass" goes to the server FAPI flow (/api/singpass/start);
// on return (?singpass=1) the form is prefilled from Myinfo for the driver
// to check before submitting. Manual sign-up remains available.
// Optional subagent code (wrong code rejected by the server).
// Sign-up logs straight in. Duplicate phone rejected with a plain message.
// ---------------------------------------------------------------------------

const LICENCES = ['Class 2', 'Class 2A', 'Class 2B', 'Class 3', 'Class 3A', 'Class 4', 'Class 5']

const SIGNUP_STEPS = ['Personal details', 'Vehicle', 'Bank', 'Documents', 'Password']

export function SignupScreen({ onSignup, onGoLogin, notice }) {
  const [step, setStep] = useState(0)
  const [form, setForm] = useState({
    fullName: '',
    surname: '',
    gender: '',
    dateOfBirth: '',
    email: '',
    phone: '',
    homeAddress: '',
    homeLat: null,
    homeLng: null,
    postalCode: '',
    nricId: '',
    referredBy: '',
    subagentCode: '',
    modeOfTransport: '',
    plateNumber: '',
    licences: [],
    jobType: '',
    bankName: '',
    bankAccountNumber: '',
    accountHolderName: '',
    password: '',
    confirmPassword: '',
  })
  const [documents, setDocuments] = useState({})
  const [singpassNote, setSingpassNote] = useState('')
  // True once Myinfo data has been retrieved and prefilled: the Myinfo
  // identity fields then become read-only (see Step 1 fields below).
  const [myinfoPrefilled, setMyinfoPrefilled] = useState(false)
  const [singpassError, setSingpassError] = useState(() =>
    new URLSearchParams(window.location.search).has('singpass_error'))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }))
  const toggleLicence = (lic) =>
    setForm((f) => ({
      ...f,
      licences: f.licences.includes(lic)
        ? f.licences.filter((l) => l !== lic)
        : [...f.licences, lic],
    }))

  // Prefill from Singpass Myinfo after returning from /api/singpass/start.
  // Profile is handed over once by the server, then deleted there.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (!params.has('singpass')) return
    window.history.replaceState({}, '', window.location.pathname)
    fetch('/api/singpass/profile', { credentials: 'same-origin' })
      .then((r) => r.json())
      .then((data) => {
        if (!data.ok || !data.profile) throw new Error('no profile')
        const p = data.profile
        setForm((f) => ({
          ...f,
          fullName: p.fullName || f.fullName,
          surname: p.surname || f.surname,
          dateOfBirth: p.dateOfBirth || f.dateOfBirth,
          email: p.email || f.email,
          phone: p.phone || f.phone,
          homeAddress: p.homeAddress || f.homeAddress,
          postalCode: p.postalCode || f.postalCode,
          nricId: p.nricId || f.nricId,
        }))
        setMyinfoPrefilled(true)
        setSingpassNote('Details filled from Singpass — please check them, then complete the rest of the form.')
      })
      .catch(() => setSingpassError(true))
  }, [])

  // Myinfo display rules after prefill: Principal Name, NRIC/FIN, Date of
  // Birth and Registered Address are shown in full and read-only; Mobile
  // Number and Email Address stay editable. Manual sign-up is unchanged.
  const roCls = myinfoPrefilled ? `${inputCls} bg-gray-100` : inputCls

  const validateStep = () => {
    if (step === 0) {
      if (!form.fullName.trim() || !form.surname.trim()) return 'Enter your full name and surname.'
      if (!form.gender) return 'Choose your gender.'
      if (!form.dateOfBirth) return 'Enter your date of birth.'
      if (!form.email.trim() || !form.phone.trim()) return 'Enter your email and phone number.'
      if (!form.homeAddress.trim() || !form.postalCode.trim()) return 'Enter your home address and postal code.'
      if (!form.nricId.trim()) return 'Enter your NRIC / ID number.'
    }
    if (step === 1) {
      if (!form.modeOfTransport) return 'Choose your mode of transport.'
      if (!form.plateNumber.trim()) return 'Enter your plate number.'
      if (form.licences.length === 0) return 'Choose at least one qualified driving licence.'
      if (!form.jobType) return 'Choose Part Time or Full Time.'
    }
    if (step === 2) {
      if (!form.bankName) return 'Choose your bank.'
      if (!form.bankAccountNumber.trim()) return 'Enter your bank account number.'
    }
    if (step === 4) {
      if (!form.password || form.password.length < 6) return 'Password must be at least 6 characters.'
      if (form.password !== form.confirmPassword) return 'Passwords do not match.'
    }
    return ''
  }

  const next = () => {
    const err = validateStep()
    if (err) {
      setError(err)
      return
    }
    setError('')
    setStep((s) => Math.min(s + 1, SIGNUP_STEPS.length - 1))
  }

  const submit = async (e) => {
    e.preventDefault()
    const err = validateStep()
    if (err) {
      setError(err)
      return
    }
    setError('')
    setBusy(true)
    try {
      await onSignup({
        fullName: form.fullName.trim(),
        surname: form.surname.trim(),
        gender: form.gender,
        dateOfBirth: form.dateOfBirth,
        email: form.email.trim(),
        phone: form.phone.trim(),
        homeAddress: form.homeAddress.trim(),
        postalCode: form.postalCode.trim(),
        nricId: form.nricId.trim(),
        referredBy: form.referredBy.trim(),
        subagentCode: form.subagentCode.trim() || undefined,
        modeOfTransport: form.modeOfTransport,
        plateNumber: form.plateNumber.trim(),
        licences: form.licences,
        jobType: form.jobType,
        bankName: form.bankName,
        bankAccountNumber: form.bankAccountNumber.trim(),
        accountHolderName: form.accountHolderName.trim() || undefined,
        documents,
        password: form.password,
      })
    } catch (err2) {
      setError(err2.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell>
      <div className="flex-1 flex flex-col">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Driver sign up</h1>
        <p className="text-sm text-gray-700 mb-4">Become a delivery driver. It only takes a few minutes.</p>

        {/* Landing: Singpass sign-up first, manual sign-up alternative
            visible on the same page (matches the Myinfo user journey). */}
        {!myinfoPrefilled && (
          <div className="mb-4">
            {!singpassError && (
              <SingpassButton onClick={() => { window.location.href = '/api/singpass/start' }} />
            )}
            {singpassError ? (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-3">
                <p className="text-sm text-red-700">{MYINFO_ERROR}</p>
                <div className="mt-3 space-y-2">
                  <SingpassButton onClick={() => { window.location.href = '/api/singpass/start' }} />
                  <button
                    type="button"
                    onClick={() => { setSingpassError(false); setStep(0) }}
                    className={secondaryBtn}
                  >
                    Sign up manually
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-4 flex items-center gap-3" aria-hidden="true">
                <div className="h-px flex-1 bg-gray-300" />
                <span className="text-xs font-semibold text-gray-600">or sign up manually</span>
                <div className="h-px flex-1 bg-gray-300" />
              </div>
            )}
          </div>
        )}
        {myinfoPrefilled && singpassNote && (
          <div className="mb-4 rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">
            {singpassNote}
          </div>
        )}

        {/* Stepper */}
        <div className="flex items-center gap-1 mb-5">
          {SIGNUP_STEPS.map((label, i) => (
            <div key={label} className="flex-1">
              <div
                className={`h-1.5 rounded-full ${i <= step ? 'bg-brand-600' : 'bg-white/60'}`}
              />
              <div
                className={`mt-1 text-[10px] leading-tight font-semibold ${
                  i === step ? 'text-gray-900' : 'text-gray-600'
                }`}
              >
                {i + 1}. {label}
              </div>
            </div>
          ))}
        </div>

        <form onSubmit={submit} className="space-y-4 flex-1 flex flex-col">
          <NoticeBox notice={notice} />
          <ErrorBox error={error} />

          {step === 0 && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Principal Name (full name)</label>
                  <input type="text" value={form.fullName} onChange={(e) => set('fullName', e.target.value)} placeholder="Full name" autoComplete="name" readOnly={myinfoPrefilled} aria-readonly={myinfoPrefilled} className={roCls} />
                </div>
                <div>
                  <label className={labelCls}>Surname</label>
                  <input type="text" value={form.surname} onChange={(e) => set('surname', e.target.value)} placeholder="Surname" autoComplete="family-name" readOnly={myinfoPrefilled} aria-readonly={myinfoPrefilled} className={roCls} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Gender</label>
                  <select value={form.gender} onChange={(e) => set('gender', e.target.value)} className={inputCls}>
                    <option value="">Select gender</option>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Date of birth</label>
                  <input type="date" value={form.dateOfBirth} onChange={(e) => set('dateOfBirth', e.target.value)} readOnly={myinfoPrefilled} aria-readonly={myinfoPrefilled} className={roCls} />
                </div>
              </div>
              <div>
                <label className={labelCls}>Email Address</label>
                <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="Email" autoComplete="email" className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Mobile Number</label>
                <input type="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} placeholder="Phone number" autoComplete="tel" className={inputCls} />
              </div>
              <AddressField
                label="Registered Address (home address)"
                value={{ address: form.homeAddress, lat: form.homeLat, lng: form.homeLng }}
                onChange={(v) => {
                  set('homeAddress', v.address)
                  set('homeLat', v.lat)
                  set('homeLng', v.lng)
                }}
                placeholder="Home address"
                disabled={myinfoPrefilled}
                alwaysOfferTyped
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Postal code</label>
                  <input type="text" inputMode="numeric" value={form.postalCode} onChange={(e) => set('postalCode', e.target.value)} placeholder="Postal code" autoComplete="postal-code" readOnly={myinfoPrefilled} aria-readonly={myinfoPrefilled} className={roCls} />
                </div>
                <div>
                  <label className={labelCls}>NRIC / FIN</label>
                  <input type="text" value={form.nricId} onChange={(e) => set('nricId', e.target.value)} placeholder="NRIC / ID number" readOnly={myinfoPrefilled} aria-readonly={myinfoPrefilled} className={roCls} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Referred By</label>
                  <input type="text" value={form.referredBy} onChange={(e) => set('referredBy', e.target.value)} placeholder="Referral code (optional)" className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Subagent code</label>
                  <input type="text" value={form.subagentCode} onChange={(e) => set('subagentCode', e.target.value)} placeholder="e.g. SUB-XXXXXX" className={inputCls} />
                </div>
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <div>
                <label className={labelCls}>Mode of Transport</label>
                <select value={form.modeOfTransport} onChange={(e) => set('modeOfTransport', e.target.value)} className={inputCls}>
                  <option value="">Select vehicle type</option>
                  {VEHICLES.map((v) => (
                    <option key={v.key} value={v.key}>{v.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Plate number</label>
                <input type="text" value={form.plateNumber} onChange={(e) => set('plateNumber', e.target.value)} placeholder="Plate number" autoCapitalize="characters" className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Qualified Driving Licences</label>
                <div className="grid grid-cols-3 gap-2">
                  {LICENCES.map((lic) => (
                    <button
                      key={lic}
                      type="button"
                      onClick={() => toggleLicence(lic)}
                      className={`rounded-lg border px-2 py-2 text-sm font-semibold ${
                        form.licences.includes(lic)
                          ? 'border-brand-600 bg-brand-600 text-white'
                          : 'border-gray-300 bg-white text-gray-700'
                      }`}
                    >
                      {lic}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className={labelCls}>Job Type</label>
                <div className="grid grid-cols-2 gap-2">
                  {['Part Time', 'Full Time'].map((jt) => (
                    <button
                      key={jt}
                      type="button"
                      onClick={() => set('jobType', jt)}
                      className={`rounded-lg border px-2 py-3 text-sm font-semibold ${
                        form.jobType === jt
                          ? 'border-brand-600 bg-brand-600 text-white'
                          : 'border-gray-300 bg-white text-gray-700'
                      }`}
                    >
                      {jt}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div>
                <label className={labelCls}>Bank name</label>
                <select value={form.bankName} onChange={(e) => set('bankName', e.target.value)} className={inputCls}>
                  <option value="">Select bank</option>
                  {SG_BANKS.map((b) => (
                    <option key={b} value={b}>{b}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Bank account number</label>
                <input type="text" inputMode="numeric" value={form.bankAccountNumber} onChange={(e) => set('bankAccountNumber', e.target.value)} placeholder="Bank account number" className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Account holder name</label>
                <input type="text" value={form.accountHolderName} onChange={(e) => set('accountHolderName', e.target.value)} placeholder="Account holder name" className={inputCls} />
              </div>
              <p className="text-xs text-gray-600">
                Withdrawals are paid to this Singapore bank account.
              </p>
            </>
          )}

          {step === 3 && (
            <SignupDocumentFields documents={documents} onChange={setDocuments} />
          )}

          {step === 4 && (
            <>
              <PasswordField
                label="Password"
                value={form.password}
                onChange={(v) => set('password', v)}
                placeholder="At least 6 characters"
                autoComplete="new-password"
              />
              <PasswordField
                label="Confirm password"
                value={form.confirmPassword}
                onChange={(v) => set('confirmPassword', v)}
                placeholder="Repeat your password"
                autoComplete="new-password"
              />
              <p className="text-xs text-gray-600">
                By signing up you agree to be contacted about deliveries and payouts.
              </p>
            </>
          )}

          <div className="flex-1" />

          <div className="space-y-2 pt-2">
            {step < SIGNUP_STEPS.length - 1 ? (
              <button type="button" onClick={next} className={primaryBtn}>
                Continue
              </button>
            ) : (
              <button type="submit" disabled={busy} className={primaryBtn}>
                {busy ? 'Creating account…' : 'Sign up'}
              </button>
            )}
            {step > 0 && (
              <button type="button" onClick={() => { setError(''); setStep((s) => s - 1) }} className={secondaryBtn}>
                Back
              </button>
            )}
            <button type="button" onClick={onGoLogin} className="w-full py-2 text-sm font-medium text-brand-700">
              Back to log in
            </button>
          </div>
        </form>
      </div>
    </AuthShell>
  )
}

// ---------------------------------------------------------------------------
// Forgot password — secure email link (2026-12-23). The server always
// answers with the same generic message; the single-use reset link is
// emailed to the account's registered email and lands on
// /reset-password (ResetPasswordScreen below).
// ---------------------------------------------------------------------------

export function ForgotScreen({ onRequestReset, onGoLogin }) {
  const [loginId, setLoginId] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!loginId.trim()) {
      setError('Enter your phone number or email.')
      return
    }
    const idError = loginIdError(loginId)
    if (idError) {
      setError(idError)
      return
    }
    setBusy(true)
    try {
      await onRequestReset(normalizeLoginId(loginId))
      setSent(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell>
      <div className="flex-1 flex flex-col justify-center">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Reset password</h1>
        <p className="text-sm text-gray-700 mb-6">
          Enter your phone number or email. We will email a reset link to the
          email address on your account.
        </p>
        {sent ? (
          <div className="space-y-4">
            <p className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-800">
              If an account matches, we have emailed a password reset link.
              Please check your email (including spam). The link expires in
              30 minutes.
            </p>
            <button type="button" onClick={onGoLogin} className={secondaryBtn}>
              Back to log in
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <ErrorBox error={error} />
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Phone number or email
              </label>
              <input
                type="text"
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
                placeholder="Phone number or email"
                autoComplete="username"
                className={inputCls}
              />
              <p className="mt-1 text-xs text-gray-600">
                Use your 8-digit SG mobile number (with or without +65) or the email on your
                account. The reset link is sent to your registered email.
              </p>
            </div>
            <button type="submit" disabled={busy} className={primaryBtn}>
              {busy ? 'Sending…' : 'Email me a reset link'}
            </button>
            <button type="button" onClick={onGoLogin} className={secondaryBtn}>
              Back to log in
            </button>
          </form>
        )}
      </div>
    </AuthShell>
  )
}

// Public reset page: opened from the emailed link
// (/reset-password?token=...). The token is single-use and expires in
// 30 minutes; after a successful reset every signed-in session for the
// account is revoked, so the user logs in again with the new password.
export function ResetPasswordScreen({ token, onCompleteReset, onGoLogin }) {
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (newPassword.length < 6) {
      setError('New password must be at least 6 characters.')
      return
    }
    if (newPassword !== confirmPassword) {
      setError('The two passwords do not match.')
      return
    }
    setBusy(true)
    try {
      await onCompleteReset(token, newPassword)
      setDone(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell>
      <div className="flex-1 flex flex-col justify-center">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Choose a new password</h1>
        <p className="text-sm text-gray-700 mb-6">
          This link can be used once. After resetting, you will be signed out
          everywhere and can log in with your new password.
        </p>
        {done ? (
          <div className="space-y-4">
            <p className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-800">
              Your password has been reset. Please log in with your new password.
            </p>
            <button type="button" onClick={onGoLogin} className={primaryBtn}>
              Go to log in
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <ErrorBox error={error} />
            <PasswordField
              label="New password"
              value={newPassword}
              onChange={setNewPassword}
              placeholder="At least 6 characters"
              autoComplete="new-password"
            />
            <PasswordField
              label="Confirm new password"
              value={confirmPassword}
              onChange={setConfirmPassword}
              placeholder="Type it again"
              autoComplete="new-password"
            />
            <button type="submit" disabled={busy} className={primaryBtn}>
              {busy ? 'Resetting…' : 'Reset password'}
            </button>
            <button type="button" onClick={onGoLogin} className={secondaryBtn}>
              Back to log in
            </button>
          </form>
        )}
      </div>
    </AuthShell>
  )
}

// ---------------------------------------------------------------------------
// Setup screen (first run, no key saved) + settings area.
// Supabase Publishable key: Save tests it first (server-side).
// Secret / service_role keys are refused with a plain explanation.
// ---------------------------------------------------------------------------

export function SetupScreen({ settings, onSaved, onGoLogin }) {
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!key.trim()) {
      setError('Paste the Supabase Publishable key.')
      return
    }
    if (/service_role|secret/i.test(key.trim())) {
      setError(
        'That looks like a Secret / service_role key. Never paste a Secret key into an app — it bypasses all database rules. Paste the Publishable key instead.',
      )
      return
    }
    setBusy(true)
    try {
      await saveSupabaseKey(key.trim())
      setSaved(true)
      onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="min-h-[100dvh] bg-gray-100 flex flex-col items-center px-5 py-8">
      <div className="w-full max-w-md space-y-5">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Set up SG Delivery Driver</h1>
          <p className="text-sm text-gray-600 mt-1">
            Before you can sign in, connect this app to its Supabase database. Paste the
            Supabase <strong>Publishable</strong> key for the paylater-sg project. The key is
            tested before it is saved, and only the last 4 characters are ever shown again.
            Never paste a Secret / service_role key here — the setup will refuse it.
          </p>
        </div>

        <div className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm space-y-1">
          <div className="flex justify-between">
            <span className="text-gray-500">Key saved</span>
            <span className="font-semibold">{settings?.configured ? 'Yes' : 'No'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">Connected to Supabase</span>
            <span className="font-semibold">{settings?.connected ? 'Yes' : 'No'}</span>
          </div>
          {settings?.keyHint && (
            <div className="flex justify-between">
              <span className="text-gray-500">Saved key ends with</span>
              <span className="font-mono font-semibold">…{settings.keyHint}</span>
            </div>
          )}
          {settings?.projectUrl && (
            <div className="flex justify-between gap-2">
              <span className="text-gray-500">Project</span>
              <span className="font-mono text-xs break-all text-right">{settings.projectUrl}</span>
            </div>
          )}
        </div>

        <form onSubmit={submit} className="rounded-lg border border-gray-200 bg-white p-4 space-y-3">
          <ErrorBox error={error} />
          {saved && <NoticeBox notice="Key saved and connected. You can now sign in." />}
          <div>
            <label className="block text-xs font-semibold text-gray-500 mb-1">
              Supabase Publishable key
            </label>
            <input
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="sb_publishable_… or eyJ…"
              autoComplete="off"
              className={inputCls}
            />
          </div>
          <button type="submit" disabled={busy} className={primaryBtn}>
            {busy ? 'Testing key…' : 'Save key'}
          </button>
          {settings?.configured && settings?.connected && (
            <button type="button" onClick={onGoLogin} className={secondaryBtn}>
              Continue to sign in
            </button>
          )}
        </form>
      </div>
    </div>
  )
}

// Settings view (no link from the sign-in page): Supabase status only
// (the driver app has no payments gateway of its own).
export function SettingsScreen({ settings, onBack }) {
  const [fresh, setFresh] = useState(settings)
  return (
    <div className="min-h-[100dvh] bg-gray-100 flex flex-col items-center px-5 py-8">
      <div className="w-full max-w-md space-y-5">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold text-gray-900">Settings</h1>
          <button type="button" onClick={onBack} className="text-sm font-medium text-brand-600">
            Back to sign in
          </button>
        </div>
        <div className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm space-y-1">
          <div className="flex justify-between">
            <span className="text-gray-500">Supabase key saved</span>
            <span className="font-semibold">{fresh?.configured ? 'Yes' : 'No'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">Connected to Supabase</span>
            <span className="font-semibold">{fresh?.connected ? 'Yes' : 'No'}</span>
          </div>
          {fresh?.keyHint && (
            <div className="flex justify-between">
              <span className="text-gray-500">Saved key ends with</span>
              <span className="font-mono font-semibold">…{fresh.keyHint}</span>
            </div>
          )}
          {fresh?.projectUrl && (
            <div className="flex justify-between gap-2">
              <span className="text-gray-500">Project</span>
              <span className="font-mono text-xs break-all text-right">{fresh.projectUrl}</span>
            </div>
          )}
          <button
            type="button"
            onClick={async () => {
              try {
                setFresh(await getSupabaseSettings())
              } catch {
                // Leave the last known state shown.
              }
            }}
            className="mt-2 text-sm font-medium text-brand-600"
          >
            Refresh connection status
          </button>
          <p className="text-xs text-gray-500 pt-1">
            To replace the saved Supabase key, use the setup screen on first run or set the
            SUPABASE_PUBLISHABLE_KEY environment variable on the server.
          </p>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Email OTP verification (2026-12-24): a new driver enters the 6-digit
// code emailed at sign-up. Until verified the server refuses Go Online
// and Accept. "Do later" lets them look around the app; a banner keeps
// reminding them and Go Online brings this screen back.
// ---------------------------------------------------------------------------

export function VerifyEmailScreen({ email, initialMessage, onVerify, onResend, onLater, onSignOut }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(initialMessage || '')
  const [busy, setBusy] = useState(false)
  const [resendIn, setResendIn] = useState(0)

  useEffect(() => {
    if (!resendIn) return undefined
    const t = setInterval(() => setResendIn((n) => Math.max(0, n - 1)), 1000)
    return () => clearInterval(t)
  }, [resendIn > 0])

  const submit = async () => {
    if (!/^\d{6}$/.test(code.trim())) {
      setError('Please enter the 6-digit code from your email.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await onVerify(code.trim())
    } catch (err) {
      setError(err.message || 'That code did not work. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const resend = async () => {
    setBusy(true)
    setError('')
    try {
      const data = await onResend()
      setNotice(data?.message || 'A new code was emailed to you. It expires in 10 minutes.')
      setResendIn(data?.resendAfterSeconds || 60)
    } catch (err) {
      setError(err.message || 'We could not send a new code. Please try again.')
      if (err.retryAfterSeconds) setResendIn(err.retryAfterSeconds)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell>
      <h1 className="text-xl font-bold text-gray-900 mb-1">Verify your email</h1>
      <p className="text-sm text-gray-700 mb-4">
        We emailed a 6-digit code to <strong>{email || 'your email'}</strong>.
        Enter it here to verify your account. You must verify before you can
        go online and take jobs. Check spam/junk if you cannot see it.
      </p>
      <div className="space-y-3">
        <ErrorBox error={error} />
        <NoticeBox notice={notice} />
        <div>
          <label className={labelCls} htmlFor="otp-code">6-digit code</label>
          <input
            id="otp-code"
            className={`${inputCls} text-center text-2xl font-bold tracking-[0.4em]`}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="••••••"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          />
        </div>
        <button type="button" className={primaryBtn} disabled={busy} onClick={submit}>
          {busy ? 'Checking…' : 'Verify email'}
        </button>
        <button
          type="button"
          className={secondaryBtn}
          disabled={busy || resendIn > 0}
          onClick={resend}
        >
          {resendIn > 0 ? `Resend code in ${resendIn}s` : 'Resend code'}
        </button>
        <div className="flex justify-between pt-1">
          <button type="button" className="text-sm font-semibold text-gray-600 underline" onClick={onLater}>
            Do later
          </button>
          <button type="button" className="text-sm font-semibold text-gray-600 underline" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </div>
    </AuthShell>
  )
}
