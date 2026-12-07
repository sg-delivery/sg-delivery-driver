import { useCallback, useEffect, useRef, useState } from 'react'
import {
  acceptOrder,
  acceptRide,
  cancelRide,
  clearSession,
  getDriverDistance,
  getDriverJobTypes,
  getDriverPreferences,
  getDriverProfile,
  getHeadingHome,
  getStoredDriver,
  getSupabaseSettings,
  getToken,
  listOrders,
  listRides,
  loginDriver,
  logoutDriver,
  normDriver,
  normJobTypes,
  normOrder,
  normRide,
  registerDriver,
  resetDriverPassword,
  saveDriverDistance,
  saveDriverLocation,
  saveDriverPreferences,
  saveHeadingHome,
  saveSession,
  setDriverDuty,
  updateRideStatus,
} from './api'
import DriverChat from './DriverChat'
import Feedback from './Feedback'
import Pickup from './Pickup'
import Rides from './Rides'
import Record from './Record'
import Wallet from './Wallet'
import Profile from './Profile'
import JobTypes from './JobTypes'
import HelpCenter from './HelpCenter'
import {
  DistancePanel,
  HeadingHomePanel,
  OrderPreferencesPanel,
} from './Preferences'
import {
  ForgotScreen,
  LoginScreen,
  SettingsScreen,
  SetupScreen,
  SignupScreen,
} from './Auth'

const STALE_ACCOUNT_ERROR = 'Driver account not found.'

// Suspension notice: the staff-set reason when one is on the account.
function suspendedMessage(drv) {
  const reason = String(drv?.suspendedReason || drv?.suspended_reason || '').trim()
  return reason
    ? `Your account is suspended. ${reason}`
    : 'Your account is suspended. Please contact our staff for help.'
}

// Three short chimes for a new job (Web Audio, no audio file needed).
function playNewJobChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    ;[0, 350, 700].forEach((delay, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = i === 2 ? 1046 : 880
      gain.gain.setValueAtTime(0.15, ctx.currentTime + delay / 1000)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay / 1000 + 0.3)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(ctx.currentTime + delay / 1000)
      osc.stop(ctx.currentTime + delay / 1000 + 0.32)
    })
  } catch {
    // Sound is a nice-to-have; a silent banner still shows.
  }
}

// Voice announcement for a new job (speechSynthesis, no audio file).
// Speaks once, after cancelling anything already being said. Skips
// silently when the browser has no speech synthesis. The short delay
// after cancel() is deliberate: speaking in the same tick as cancel()
// is dropped by Chrome on Android.
function speakNewJob(text) {
  try {
    if (!('speechSynthesis' in window)) return
    window.speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'en-SG'
    setTimeout(() => {
      try {
        window.speechSynthesis.speak(u)
      } catch {}
    }, 100)
  } catch {
    // Voice is a nice-to-have; a silent banner still shows.
  }
}

function stopSpeaking() {
  try {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel()
  } catch {}
}

// Short pickup area for speaking: the street part of the address.
function shortPickupArea(address) {
  const a = String(address || '').split(',')[0].trim()
  return (a || 'pickup').slice(0, 48)
}

function spokenFare(fareCents) {
  const dollars = (Number(fareCents) || 0) / 100
  return dollars.toFixed(2).replace(/\.00$/, '')
}

function MissionScreen() {
  return (
    <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
      <h1 className="text-lg font-bold">Mission</h1>
      <div className="rounded-2xl bg-white border border-gray-200 p-5">
        <div className="text-sm text-gray-500">Total Rewards Redeemed</div>
        <div className="text-3xl font-bold mt-1">S$0</div>
      </div>
      <div className="rounded-2xl bg-white border border-gray-200 p-5 text-center">
        <div className="font-bold">There are no missions yet</div>
        <p className="text-sm text-gray-500 mt-1">
          Missions and rewards will appear here when the admin creates them.
        </p>
      </div>
    </div>
  )
}

export default function App() {
  const [booted, setBooted] = useState(false)
  const [bootError, setBootError] = useState('')
  const [settings, setSettings] = useState(null)
  const [view, setView] = useState('login') // setup|settings|login|signup|forgot|pickup|rides|record|wallet|mission|admin|profile|jobtypes|help|feedback
  const [driver, setDriver] = useState(() => getStoredDriver())
  const [signedIn, setSignedIn] = useState(() => Boolean(getToken()))
  const [notice, setNotice] = useState('')
  const [chatLocked, setChatLocked] = useState(false)
  const [chatOrderName, setChatOrderName] = useState('')

  const [onDuty, setOnDuty] = useState(false)
  const [orders, setOrders] = useState([])
  const [rides, setRides] = useState([])
  const [myRides, setMyRides] = useState([])
  const [activeRide, setActiveRide] = useState(null)
  const [enabledJobTypes, setEnabledJobTypes] = useState([])
  const [preferences, setPreferences] = useState(null)
  const [distancePick, setDistancePick] = useState('any')
  const [headingHome, setHeadingHome] = useState(null)
  const [gps, setGps] = useState(null)
  const [gpsState, setGpsState] = useState('')

  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [panel, setPanel] = useState(null) // preferences | distance | headinghome
  const [newJob, setNewJob] = useState(null) // {id, sgNumber} banner
  const [newRide, setNewRide] = useState(null) // {id, rideNumber} banner
  const [acceptedBanner, setAcceptedBanner] = useState('')
  const [highlightJobId, setHighlightJobId] = useState(null)
  const [highlightRideId, setHighlightRideId] = useState(null)
  // Voice announcements for new jobs — speaker ON by default; the driver
  // can switch it off in the ≡ side bar. Persisted on this phone only.
  const [voiceOn, setVoiceOn] = useState(() => {
    try {
      return localStorage.getItem('sgd_voice') !== 'off'
    } catch {
      return true
    }
  })

  const seenJobIdsRef = useRef(new Set())
  const baselineRef = useRef(new Set())
  const alertedRef = useRef(new Set())
  const rideBaselineRef = useRef(new Set())
  const rideAlertedRef = useRef(new Set())
  const onDutyRef = useRef(false)
  onDutyRef.current = onDuty

  // ---- data loading ----

  const refreshOrders = useCallback(async () => {
    if (!getToken()) return
    try {
      const d = await listOrders(getToken(), 100)
      const raw = Array.isArray(d.orders) ? d.orders : Array.isArray(d) ? d : []
      const list = raw.map(normOrder).filter(Boolean)
      setOrders(list)
      return list
    } catch {
      return null
    }
  }, [])

  const refreshRides = useCallback(async () => {
    if (!getToken()) return
    try {
      const d = await listRides(getToken())
      const available = Array.isArray(d.rides) ? d.rides : []
      const mine = Array.isArray(d.myRides) ? d.myRides : []
      setRides(available.map(normRide).filter(Boolean))
      setMyRides(mine.map(normRide).filter(Boolean))
      setActiveRide(d.activeRide ? normRide(d.activeRide) : null)
      return d
    } catch {
      return null
    }
  }, [])

  const loadDriverData = useCallback(async () => {
    const token = getToken()
    if (!token) return
    try {
      const p = await getDriverProfile(token)
      const d = normDriver(p.driver ?? p)
      if (d) {
        setDriver(d)
        if (d.onDuty !== undefined) setOnDuty(Boolean(d.onDuty))
      }
    } catch {
      // Profile errors are handled by the stale-login check; other reads
      // below still try.
    }
    try {
      const jt = await getDriverJobTypes(token)
      setEnabledJobTypes(normJobTypes(jt).enabled)
    } catch {}
    try {
      const pr = await getDriverPreferences(token)
      setPreferences(pr.prefs ?? pr.preferences ?? pr)
    } catch {}
    try {
      const dist = await getDriverDistance(token)
      setDistancePick(dist.distance ?? dist ?? 'any')
    } catch {}
    try {
      const hh = await getHeadingHome(token)
      const h = hh.headingHome ?? hh
      setHeadingHome(h && (h.address || h.lat) ? { address: h.address || '', lat: h.lat ?? null, lng: h.lng ?? null } : null)
    } catch {}
    await refreshOrders()
    await refreshRides()
  }, [refreshOrders, refreshRides])

  const refreshSettings = useCallback(async () => {
    const d = await getSupabaseSettings()
    setSettings(d)
    return d
  }, [])

  // Boot: check Supabase setup state, then route to setup / sign-in / pickup.
  // Stale-login re-check: only "Driver account not found." signs the driver
  // out; network problems leave the login alone.
  useEffect(() => {
    let alive = true
    refreshSettings()
      .then(async (d) => {
        if (!alive) return
        if (!d.configured) {
          setView('setup')
          setBooted(true)
          return
        }
        if (getToken()) {
          try {
            await getDriverProfile(getToken())
            setView('pickup')
          } catch (err) {
            if (err.message === STALE_ACCOUNT_ERROR) {
              clearSession()
              setDriver(null)
              setSignedIn(false)
              setNotice('Your driver account was not found. It may have been removed — please sign in again or contact the admin.')
              setView('login')
            } else {
              // Network problem: leave the login alone.
              setView('pickup')
            }
          }
        } else {
          setView('login')
        }
        setBooted(true)
      })
      .catch((err) => {
        if (!alive) return
        setBootError(err.message)
        setBooted(true)
      })
    return () => {
      alive = false
    }
  }, [refreshSettings])

  useEffect(() => {
    if (signedIn) loadDriverData()
  }, [signedIn, loadDriverData])

  // Poll orders + rides while signed in (Pickup list, Rides list,
  // Record, and new-job alerts).
  useEffect(() => {
    if (!signedIn) return undefined
    const t = setInterval(() => {
      refreshOrders()
      refreshRides()
    }, 20000)
    return () => clearInterval(t)
  }, [signedIn, refreshOrders, refreshRides])

  // ---- new-job alerts ----
  // Baseline: jobs already waiting when going on duty never alert.
  // Only jobs that appear afterwards, while On Duty, alert — once each.
  useEffect(() => {
    if (!onDuty) {
      alertedRef.current = new Set()
      rideAlertedRef.current = new Set()
      return
    }
    baselineRef.current = new Set(
      orders.filter((o) => o.status === 'searching').map((o) => o.id),
    )
    rideBaselineRef.current = new Set(
      rides.filter((r) => r.status === 'searching').map((r) => r.id),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onDuty])

  useEffect(() => {
    if (!onDuty) return
    const searching = orders.filter((o) => o.status === 'searching')
    const fresh = searching.filter(
      (o) => !baselineRef.current.has(o.id) && !alertedRef.current.has(o.id),
    )
    if (fresh.length > 0) {
      fresh.forEach((o) => alertedRef.current.add(o.id))
      const first = fresh[0]
      setNewJob({ id: first.id, sgNumber: first.sgNumber })
      playNewJobChime()
      // Same conditions as the chime and banner: On Duty, a job that
      // appeared after going on duty, announced once.
      if (voiceOn) {
        speakNewJob(
          `New job. Pickup ${shortPickupArea(first.pickupAddress)}, ${spokenFare(first.fareCents)} dollars.`,
        )
      }
      if (navigator.vibrate) navigator.vibrate([200, 100, 200, 100, 200])
    }
  }, [orders, onDuty, voiceOn])

  // ---- new-ride alerts ---- Same shape as new-job alerts: baseline is
  // rides already waiting when going on duty; only rides that appear
  // afterwards, while On Duty, alert — once each.
  useEffect(() => {
    if (!onDuty) return
    const searching = rides.filter((r) => r.status === 'searching')
    const fresh = searching.filter(
      (r) => !rideBaselineRef.current.has(r.id) && !rideAlertedRef.current.has(r.id),
    )
    if (fresh.length > 0) {
      fresh.forEach((r) => rideAlertedRef.current.add(r.id))
      const first = fresh[0]
      setNewRide({ id: first.id, rideNumber: first.rideNumber })
      playNewJobChime()
      if (voiceOn) {
        const farePart =
          first.pricing === 'metered' || first.fareCents == null
            ? 'Metered fare.'
            : `${spokenFare(first.fareCents)} dollars.`
        speakNewJob(`New ride. Pickup ${shortPickupArea(first.pickupAddress)}, ${farePart}`)
      }
      if (navigator.vibrate) navigator.vibrate([200, 100, 200, 100, 200])
    }
  }, [rides, onDuty, voiceOn])

  // ---- on-duty GPS ----
  // Save the driver's position every 10s while On Duty (server sends
  // order_id null for duty saves), so the customer can watch the car
  // travel to pickup and Admin can see the driver on the map. Stop on
  // going Offline. The in-flight guard stops a slow GPS fix from
  // stacking up calls at the 10s pace.
  useEffect(() => {
    if (!onDuty) return undefined
    let stopped = false
    let inFlight = false
    const savePosition = () => {
      if (inFlight) return
      if (!navigator.geolocation) {
        setGpsState('Location is not available on this device, so distance filters do not apply.')
        return
      }
      inFlight = true
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          inFlight = false
          if (stopped) return
          const { latitude, longitude } = pos.coords
          setGps({ lat: latitude, lng: longitude })
          setGpsState('')
          saveDriverLocation(getToken(), latitude, longitude).catch(() => {
            // Location saves are best-effort; the driver keeps working.
          })
        },
        () => {
          inFlight = false
          if (stopped) return
          setGpsState('Location permission is off or no fix yet — distance filters do not apply. Turn location on for this app to filter jobs by distance.')
        },
        { enableHighAccuracy: true, timeout: 10000 },
      )
    }
    savePosition()
    const t = setInterval(savePosition, 10000)
    return () => {
      stopped = true
      clearInterval(t)
    }
  }, [onDuty])

  // ---- auth handlers ----

  const enterSignedIn = (data) => {
    const token = data.token
    const drv = normDriver(data.driver) || data.driver || null
    if (token) saveSession(token, drv)
    setDriver(drv)
    setSignedIn(true)
    setNotice('')
    setView('pickup')
    return drv
  }

  const handleLogin = async (loginId, password) => {
    const data = await loginDriver(loginId, password)
    const drv = enterSignedIn(data)
    // A suspended driver is told right away on sign-in.
    if (drv && drv.suspended === true) {
      setNotice(suspendedMessage(drv))
    }
  }

  const handleSignup = async (body) => {
    const data = await registerDriver(body)
    const drv = enterSignedIn(data)
    // A new sign-up waits for staff approval: the Pickup tab shows the
    // waiting state, and the message is shown here too right away.
    if (drv && drv.approved === false) {
      setNotice('Your account is waiting for approval from our staff. You\'ll be able to go on duty once approved.')
    }
  }

  const handleReset = async (loginId, newPassword) => {
    await resetDriverPassword(loginId, newPassword)
    const data = await loginDriver(loginId, newPassword)
    enterSignedIn(data)
    setNotice('Password updated — you are now signed in.')
  }

  const handleLogout = useCallback(async (msg) => {
    const token = getToken()
    try {
      if (token) await logoutDriver(token)
    } catch {
      // Local sign-out still proceeds if the server call fails.
    }
    clearSession()
    setDriver(null)
    setSignedIn(false)
    setOnDuty(false)
    setOrders([])
    setRides([])
    setMyRides([])
    setActiveRide(null)
    setNewJob(null)
    setNewRide(null)
    setSidebarOpen(false)
    setView('login')
    setNotice(msg || 'You have signed out.')
  }, [])

  const handleSetupSaved = async () => {
    await refreshSettings()
    setView('login')
    setNotice('Supabase key saved. Sign in to continue.')
  }

  const goView = (v) => {
    if (!signedIn) return
    if (chatLocked) return
    setNotice('')
    setSidebarOpen(false)
    setView(v)
  }

  const toggleDuty = async () => {
    const next = !onDuty
    // Unapproved drivers cannot go online — the server refuses it too.
    if (next && driver?.approved === false) {
      setNotice('Your account is waiting for approval from our staff. You\'ll be able to go on duty once approved.')
      return
    }
    // Suspended drivers cannot go online — the server refuses it too.
    if (next && driver?.suspended === true) {
      setNotice(suspendedMessage(driver))
      return
    }
    try {
      await setDriverDuty(getToken(), next)
    } catch {
      // Duty is also kept locally so a failed save does not strand the UI.
    }
    setOnDuty(next)
    if (!next) {
      setNewJob(null)
      setNewRide(null)
      stopSpeaking()
    }
  }

  const toggleVoice = () => {
    const next = !voiceOn
    setVoiceOn(next)
    try {
      localStorage.setItem('sgd_voice', next ? 'on' : 'off')
    } catch {}
    if (!next) stopSpeaking()
  }

  const handleAccept = async (order) => {
    try {
      await acceptOrder(getToken(), order.id)
    } catch (err) {
      setNotice(err.message)
      return
    }
    await refreshOrders()
    setAcceptedBanner(`Job ${order.sgNumber || `#${order.id}`} accepted`)
    setHighlightJobId(order.id)
    setNewJob(null)
    setView('record')
  }

  const handleAcceptRide = async (ride) => {
    try {
      await acceptRide(getToken(), ride.id)
    } catch (err) {
      setNotice(err.message)
      return
    }
    await refreshRides()
    setAcceptedBanner(`Ride ${ride.rideNumber || `#${ride.id}`} accepted`)
    setHighlightRideId(ride.id)
    setNewRide(null)
    setView('rides')
  }

  const handleRideStatus = async (rideId, stage, meterFareCents) => {
    await updateRideStatus(getToken(), rideId, stage, meterFareCents)
    await refreshRides()
  }

  const handleRideCancel = async (rideId, reason) => {
    await cancelRide(getToken(), rideId, reason)
    await refreshRides()
  }

  const openAdminChat = (order) => {
    setChatOrderName(order?.sgNumber || '')
    setSidebarOpen(false)
    setView('admin')
  }

  const hasActiveJob = orders.some((o) =>
    ['accepted', 'arrived', 'picked_up'].includes(o.status),
  )

  const hasActiveRide = Boolean(activeRide)

  // Staff approval: a missing flag (older saved session) counts as
  // approved, so existing drivers keep working.
  const isApproved = driver?.approved !== false

  // Staff suspension: a missing flag (older saved session) counts as
  // not suspended, so existing drivers keep working.
  const isSuspended = driver?.suspended === true

  // ---- render ----

  if (!booted) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-gray-100">
        <div className="text-gray-500 text-sm">Loading SG Delivery Driver…</div>
      </div>
    )
  }

  if (bootError && !settings) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-gray-100 px-5">
        <div className="w-full max-w-md rounded-2xl bg-white border border-gray-200 p-6 text-center">
          <h1 className="text-lg font-bold mb-2">Could not reach the server</h1>
          <p className="text-sm text-gray-600 mb-4">{bootError}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white"
          >
            Try again
          </button>
        </div>
      </div>
    )
  }

  // Admin chat is a full-screen fixed panel; it replaces the nav shell.
  if (view === 'admin' && signedIn) {
    return (
      <DriverChat
        orderName={chatOrderName}
        onLeave={() => setView('pickup')}
        onLockChange={setChatLocked}
      />
    )
  }

  if (view === 'setup' || (settings && !settings.configured)) {
    return (
      <SetupScreen
        settings={settings}
        onSaved={handleSetupSaved}
        onGoLogin={() => setView('login')}
      />
    )
  }

  if (view === 'settings') {
    return <SettingsScreen settings={settings} onBack={() => setView('login')} />
  }

  if (!signedIn) {
    if (view === 'signup') {
      return <SignupScreen onSignup={handleSignup} onGoLogin={() => setView('login')} notice={notice} />
    }
    if (view === 'forgot') {
      return <ForgotScreen onReset={handleReset} onGoLogin={() => setView('login')} />
    }
    return (
      <LoginScreen
        onLogin={handleLogin}
        onGoSignup={() => setView('signup')}
        onGoForgot={() => setView('forgot')}
        onGoSettings={() => setView('settings')}
        notice={notice}
      />
    )
  }

  const sidebarItems = [
    { key: 'pickup', label: 'Pickup' },
    { key: 'rides', label: 'Rides' },
    { key: 'record', label: 'Record' },
    { key: 'wallet', label: 'Wallet' },
    { key: 'mission', label: 'Mission' },
    { key: 'admin', label: 'Admin' },
    { key: 'feedback', label: 'Feedback' },
    { key: 'profile', label: 'Profile' },
    { key: 'jobtypes', label: 'My Job Types' },
    { key: 'headinghome', label: 'Heading home', panel: true },
    { key: 'distance', label: 'Distance', panel: true },
    { key: 'preferences', label: 'Order Preferences', panel: true },
  ]

  return (
    <div className="min-h-[100dvh] bg-gray-100 flex flex-col">
      {/* Duty row — pinned flush at the very top of every Driver tab */}
      <header className="sticky top-0 z-30 bg-white border-b border-gray-200">
        <div className="max-w-2xl mx-auto flex items-center gap-2 px-3 py-2.5">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="text-2xl leading-none px-1 text-gray-800"
            aria-label="Menu"
          >
            ≡
          </button>
          <span
            className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
              onDuty ? 'bg-green-100 text-green-700' : 'bg-gray-200 text-gray-600'
            }`}
          >
            {onDuty ? '● On Duty' : '○ Offline'}
          </span>
          <span className="flex-1 text-center">
            <span className="inline-block rounded-md bg-brand-600 text-white px-3 py-1 text-sm font-bold">
              Driver
            </span>
          </span>
          <button
            type="button"
            onClick={toggleDuty}
            disabled={(!isApproved || isSuspended) && !onDuty}
            className={`rounded-full px-3 py-1.5 text-xs font-bold disabled:opacity-40 ${
              onDuty ? 'bg-gray-200 text-gray-700' : 'bg-brand-600 text-white'
            }`}
          >
            {onDuty ? 'Go offline' : 'Go Online'}
          </button>
        </div>
      </header>

      {/* New-job banner — on every tab while On Duty */}
      {newJob && onDuty && (
        <div className="sticky top-[52px] z-20 bg-brand-600 text-white">
          <div className="max-w-2xl mx-auto flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="text-sm font-bold">
              🔔 New job! {newJob.sgNumber || ''}
            </span>
            <span className="flex gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setView('pickup')
                  setHighlightJobId(newJob.id)
                  setNewJob(null)
                }}
                className="rounded-full bg-white text-brand-700 px-3 py-1 text-xs font-bold"
              >
                View job
              </button>
              <button
                type="button"
                onClick={() => setNewJob(null)}
                className="rounded-full bg-white/20 px-3 py-1 text-xs font-bold"
              >
                Dismiss
              </button>
            </span>
          </div>
        </div>
      )}

      {/* New-ride banner — on every tab while On Duty */}
      {newRide && onDuty && (
        <div className="sticky top-[52px] z-20 bg-brand-600 text-white">
          <div className="max-w-2xl mx-auto flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="text-sm font-bold">
              🔔 New ride! {newRide.rideNumber || ''}
            </span>
            <span className="flex gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setView('rides')
                  setHighlightRideId(newRide.id)
                  setNewRide(null)
                }}
                className="rounded-full bg-white text-brand-700 px-3 py-1 text-xs font-bold"
              >
                View ride
              </button>
              <button
                type="button"
                onClick={() => setNewRide(null)}
                className="rounded-full bg-white/20 px-3 py-1 text-xs font-bold"
              >
                Dismiss
              </button>
            </span>
          </div>
        </div>
      )}

      {notice && (
        <div className="px-4 pt-3 max-w-2xl mx-auto w-full">
          <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800 flex justify-between gap-2">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice('')} className="font-semibold underline shrink-0">
              Dismiss
            </button>
          </div>
        </div>
      )}

      <main className="flex-1 min-h-0">
        {view === 'pickup' && (
          <Pickup
            orders={orders}
            enabledJobTypes={enabledJobTypes}
            preferences={preferences}
            distancePick={distancePick}
            headingHome={headingHome}
            gps={gps}
            gpsState={gpsState}
            onDuty={onDuty}
            isApproved={isApproved}
            isSuspended={isSuspended}
            suspendedReason={driver?.suspendedReason || ''}
            hasActiveJob={hasActiveJob || hasActiveRide}
            highlightJobId={highlightJobId}
            onAccept={handleAccept}
            onRefresh={refreshOrders}
          />
        )}
        {view === 'rides' && (
          <Rides
            rides={rides}
            myRides={myRides}
            activeRide={activeRide}
            gps={gps}
            gpsState={gpsState}
            onDuty={onDuty}
            isApproved={isApproved}
            isSuspended={isSuspended}
            suspendedReason={driver?.suspendedReason || ''}
            hasActiveJob={hasActiveJob}
            highlightRideId={highlightRideId}
            onAccept={handleAcceptRide}
            onStatus={handleRideStatus}
            onCancel={handleRideCancel}
            onRefresh={refreshRides}
          />
        )}
        {view === 'record' && (
          <Record
            orders={orders}
            onChanged={refreshOrders}
            acceptedBanner={acceptedBanner}
            highlightJobId={highlightJobId}
            onOpenAdminChat={openAdminChat}
            onRefresh={refreshOrders}
          />
        )}
        {view === 'wallet' && (
          <Wallet driver={driver} onDriverChanged={loadDriverData} />
        )}
        {view === 'mission' && <MissionScreen />}
        {view === 'feedback' && <Feedback orders={orders} />}
        {view === 'profile' && (
          <Profile
            driver={driver}
            onSignOut={handleLogout}
            onOpenAdminChat={() => openAdminChat(null)}
            onGoHelp={() => goView('help')}
            onGoJobTypes={() => goView('jobtypes')}
          />
        )}
        {view === 'jobtypes' && <JobTypes />}
        {view === 'help' && (
          <HelpCenter
            orders={orders}
            onOpenAdminChat={openAdminChat}
            onGoOffline={() => setOnDuty(false)}
            onBack={() => setView('profile')}
          />
        )}
      </main>

      {/* ≡ side bar */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 flex">
          <div className="w-72 max-w-[80vw] bg-white h-full shadow-xl flex flex-col">
            <div className="px-4 py-4 border-b border-gray-200 flex items-center justify-between">
              <div>
                <div className="font-bold">{driver?.fullName || 'Driver'}</div>
                <div className="text-xs text-gray-500">
                  {driver?.phone || ''} · {onDuty ? 'On Duty' : 'Offline'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="text-xl text-gray-500 px-1"
                aria-label="Close menu"
              >
                ✕
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto nice-scroll py-2">
              {sidebarItems.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    if (item.panel) {
                      setSidebarOpen(false)
                      setPanel(item.key)
                    } else {
                      goView(item.key)
                    }
                  }}
                  className={`w-full text-left px-4 py-3 text-sm font-semibold ${
                    view === item.key ? 'text-brand-600 bg-orange-50' : 'text-gray-700'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </nav>
            <div className="p-4 border-t border-gray-200 space-y-2">
              <button
                type="button"
                onClick={toggleVoice}
                className="w-full flex items-center justify-between rounded-lg border border-gray-300 px-3 py-2.5 text-sm font-semibold text-gray-700"
              >
                <span>🔊 Voice announcements</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                    voiceOn ? 'bg-green-100 text-green-700' : 'bg-gray-200 text-gray-600'
                  }`}
                >
                  {voiceOn ? 'On' : 'Off'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => handleLogout()}
                className="w-full rounded-lg border border-gray-300 py-2.5 text-sm font-semibold text-gray-700"
              >
                Sign out
              </button>
            </div>
          </div>
          <div className="flex-1 bg-black/40" onClick={() => setSidebarOpen(false)} />
        </div>
      )}

      {/* Side-bar panels */}
      {panel === 'preferences' && (
        <OrderPreferencesPanel
          prefs={preferences}
          onSave={async (prefs) => {
            await saveDriverPreferences(getToken(), prefs)
            setPreferences(prefs)
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === 'distance' && (
        <DistancePanel
          distance={distancePick}
          gpsState={gpsState}
          onSave={async (v) => {
            await saveDriverDistance(getToken(), v)
            setDistancePick(v)
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === 'headinghome' && (
        <HeadingHomePanel
          headingHome={headingHome}
          onSave={async (address, lat, lng) => {
            await saveHeadingHome(getToken(), address, lat, lng)
            setHeadingHome({ address, lat, lng })
          }}
          onClear={async () => {
            await saveHeadingHome(getToken(), '', null, null)
            setHeadingHome(null)
          }}
          onClose={() => setPanel(null)}
        />
      )}

      {/* Bottom bar — only Pickup, Rides, Record, Wallet, Admin */}
      <nav className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 z-20">
        <div className="max-w-2xl mx-auto grid grid-cols-5">
          {[
            { key: 'pickup', label: 'Pickup' },
            { key: 'rides', label: 'Rides' },
            { key: 'record', label: 'Record' },
            { key: 'wallet', label: 'Wallet' },
            { key: 'admin', label: 'Admin' },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => goView(t.key)}
              disabled={chatLocked}
              className={`py-3.5 text-sm font-semibold disabled:opacity-40 ${
                view === t.key ? 'text-brand-600' : 'text-gray-500'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  )
}
