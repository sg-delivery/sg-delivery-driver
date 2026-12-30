import { useCallback, useEffect, useRef, useState } from 'react'
import {
  acceptOrder,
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
  loginDriver,
  logoutDriver,
  normDriver,
  normJobTypes,
  normOrder,
  registerDriver,
  completePasswordReset,
  requestPasswordReset,
  saveDriverDistance,
  saveDriverLocation,
  saveDriverPreferences,
  saveHeadingHome,
  saveSession,
  sendDriverEmailOtp,
  setDriverDuty,
  verifyDriverEmailOtp,
} from './api'
import DriverChat from './DriverChat'
import RefreshButton from './RefreshButton.jsx'
import Feedback from './Feedback'
import Pickup from './Pickup'
import Optimize from './Optimize'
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
import { filterAvailableJobs } from './availableJobs'
import { updateAppBadge, androidNotify, requestAndroidNotifications, syncAndroidJobWatcher } from './appBadge'
import {
  createAlertTracker,
  resetAlertTracker,
  detectNewJobs,
  notificationStatus,
  notificationStatusLabel,
} from './newJobAlerts'
import {
  isJobListView,
  mergeOrdersIfChanged,
  refreshIntervalForView,
  shouldAutoRefresh,
} from './autoRefresh'
import {
  ForgotScreen,
  ResetPasswordScreen,
  LoginScreen,
  SettingsScreen,
  SetupScreen,
  SignupScreen,
  VerifyEmailScreen,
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

// Browsers block sound until the driver taps something; the Enable
// notifications tap doubles as the unlock so later beeps can play.
function unlockNewJobSound() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    if (ctx.state === 'suspended') ctx.resume()
  } catch {}
}

// System notification for a new job (only when permission granted).
// tag + renotify:false means the same job never alerts twice.
// No vibration (Jayson, 24 Dec 2026): banner + sound + voice only.
function showNewJobNotification(fresh, onOpen, availableCount) {
  try {
    const first0=fresh[0]; const title0=fresh.length>1?`${fresh.length} new jobs!`:`New job! ${first0.sgNumber||''}`.trim(); if(androidNotify(title0,`Pickup ${shortPickupArea(first0.pickupAddress)} · S$${spokenFare(first0.fareCents)}`,availableCount??fresh.length)) return
    if (!('Notification' in window) || window.Notification.permission !== 'granted') return
    const first = fresh[0]
    const title =
      fresh.length > 1 ? `${fresh.length} new jobs!` : `New job! ${first.sgNumber || ''}`.trim()
    const n = new window.Notification(title, {
      body: `Pickup ${shortPickupArea(first.pickupAddress)} · S$${spokenFare(first.fareCents)}`,
      tag: fresh.length > 1 ? 'sg-new-jobs' : `sg-new-job-${first.id}`,
      renotify: false,
    })
    n.onclick = () => {
      try { window.focus() } catch {}
      n.close()
      onOpen(first)
    }
  } catch {
    // Banner + beep still fired.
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
  const [view, setView] = useState(() =>
    new URLSearchParams(window.location.search).has('singpass') ||
    new URLSearchParams(window.location.search).has('singpass_error')
      ? 'signup'
      : 'login') // setup|settings|login|signup|forgot|pickup|record|wallet|mission|admin|profile|jobtypes|help|feedback
  // Emailed password-reset link (/reset-password?token=...): capture
  // the token once and strip it from the address bar/history at once.
  const [resetLink] = useState(() => {
    try {
      if (window.location.pathname !== '/reset-password') return null
      const t = new URLSearchParams(window.location.search).get('token') || ''
      window.history.replaceState({}, '', '/')
      return t
    } catch {
      return null
    }
  })
  const [showResetPage, setShowResetPage] = useState(() => resetLink !== null)
  const resetToken = resetLink || ''
  const [driver, setDriver] = useState(() => getStoredDriver())
  const [signedIn, setSignedIn] = useState(() => Boolean(getToken()))
  const [notice, setNotice] = useState('')
  const [chatLocked, setChatLocked] = useState(false)
  const [chatOrderName, setChatOrderName] = useState('')
  // Email OTP (2026-12-24): unverified new drivers see the verify
  // screen first; "Do later" skips to the app with a banner, but Go
  // Online / Accept stay blocked (server enforces too).
  const [verifySkipped, setVerifySkipped] = useState(false)
  const [otpMessage, setOtpMessage] = useState('')

  const [onDuty, setOnDuty] = useState(false)
  const [orders, setOrders] = useState([])
  const [ordersUpdatedAt, setOrdersUpdatedAt] = useState(null)
  const [ordersRefreshing, setOrdersRefreshing] = useState(false)
  const [enabledJobTypes, setEnabledJobTypes] = useState([])
  const [preferences, setPreferences] = useState(null)
  const [distancePick, setDistancePick] = useState('any')
  const [headingHome, setHeadingHome] = useState(null)
  const [gps, setGps] = useState(null)
  const [gpsState, setGpsState] = useState('')
  // True while the GPS loop is running (On Duty or a job in progress).
  const [gpsSharing, setGpsSharing] = useState(false)
  // Consecutive failed location saves; shown as a warning at 3+.
  const [gpsFailures, setGpsFailures] = useState(0)

  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [panel, setPanel] = useState(null) // preferences | distance | headinghome
  const [newJob, setNewJob] = useState(null) // {id, sgNumber, count} banner
  const [notifStatus, setNotifStatus] = useState(() => notificationStatus())
  const [acceptedBanner, setAcceptedBanner] = useState('')
  const [highlightJobId, setHighlightJobId] = useState(null)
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
  const alertTrackerRef = useRef(createAlertTracker())
  const onDutyRef = useRef(false)
  onDutyRef.current = onDuty
  const ordersRefreshPromiseRef = useRef(null)
  const ordersRefreshQueuedRef = useRef(null)

  // ---- data loading ----

  const refreshOrders = useCallback((options = {}) => {
    if (!getToken()) return Promise.resolve(null)
    // One request at a time: the 3-second auto-refresh, the manual
    // refresh buttons and post-action refreshes all share this guard,
    // so polls can never overlap or pile up on a slow connection.
    if (ordersRefreshPromiseRef.current) {
      // A forced refresh (e.g. right after Accept) must not be
      // satisfied by a poll that started before the action: queue
      // exactly one trailing refresh behind the in-flight one.
      if (options?.force && !ordersRefreshQueuedRef.current) {
        ordersRefreshQueuedRef.current = ordersRefreshPromiseRef.current.then(() => {
          ordersRefreshQueuedRef.current = null
          return refreshOrders()
        })
        return ordersRefreshQueuedRef.current
      }
      return ordersRefreshPromiseRef.current
    }
    setOrdersRefreshing(true)
    const promise = (async () => {
      try {
        const d = await listOrders(getToken(), 100)
        const raw = Array.isArray(d.orders) ? d.orders : Array.isArray(d) ? d : []
        const list = raw.map(normOrder).filter(Boolean)
        // Identical poll results keep the previous array reference:
        // no re-render, no map flicker, no scroll reset.
        setOrders((previous) => mergeOrdersIfChanged(previous, list))
        setOrdersUpdatedAt(Date.now())
        return list
      } catch {
        return null
      } finally {
        if (ordersRefreshPromiseRef.current === promise) {
          ordersRefreshPromiseRef.current = null
        }
        setOrdersRefreshing(false)
      }
    })()
    ordersRefreshPromiseRef.current = promise
    return promise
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
  }, [refreshOrders])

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

  // Poll orders while signed in. Available / Recommend auto-refresh
  // every 3 seconds (Jayson, 2026-12-24); other tabs keep the slower
  // 20-second background cadence for Record and new-job alerts.
  // Paused while the tab is hidden, the phone is offline, or a modal
  // (side bar, preferences/distance/heading-home panel, locked chat,
  // or any open dialog) is up — and it catches up immediately when
  // the driver comes back instead of waiting for the next tick.
  useEffect(() => {
    if (!signedIn) return undefined
    const tick = () => {
      const modalOpen =
        sidebarOpen ||
        Boolean(panel) ||
        chatLocked ||
        Boolean(document.querySelector('dialog[open], [role="dialog"]'))
      if (
        shouldAutoRefresh({
          signedIn,
          view,
          hidden: document.hidden,
          online: navigator.onLine,
          modalOpen,
        })
      ) {
        refreshOrders()
      }
    }
    // Fresh list the moment Available / Recommend opens (or a modal
    // closes over it); the interval then keeps it current.
    if (isJobListView(view)) tick()
    const t = setInterval(tick, refreshIntervalForView(view))
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', tick)
    return () => {
      clearInterval(t)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', tick)
    }
  }, [signedIn, view, sidebarOpen, panel, chatLocked, refreshOrders])

  // ---- new-job alerts ----
  // Banner + beep + voice + browser Notification (if permitted);
  // no vibration (Jayson said vibration no need, 24 Dec 2026)
  // when the 3-second auto-refresh finds a job that was not there
  // before. Only jobs matching ON types / Order Preferences /
  // Heading Home alert (same filter as the Available list), jobs
  // already waiting at go-online are baseline, and each job alerts
  // once only — see newJobAlerts.js.
  useEffect(() => {
    if (!onDuty) resetAlertTracker(alertTrackerRef.current)
  }, [onDuty])

  // Icon badge = matching Available jobs while On Duty (0 off duty).
  useEffect(() => {
    const count = signedIn && onDuty ? filterAvailableJobs(orders,{enabledJobTypes,preferences,headingHome,gps}).length : 0
    updateAppBadge(count)
  }, [signedIn,onDuty,orders,enabledJobTypes,preferences,headingHome,gps])
  useEffect(()=>{ syncAndroidJobWatcher(signedIn?getToken():'', signedIn&&onDuty) },[signedIn,onDuty])

  useEffect(() => {
    if (!onDuty || !ordersUpdatedAt) return
    const available = filterAvailableJobs(orders, {
      enabledJobTypes,
      preferences,
      headingHome,
      gps,
    })
    const allSearchingIds = orders
      .filter((o) => o.status === 'searching')
      .map((o) => o.id)
    const fresh = detectNewJobs(alertTrackerRef.current, available, allSearchingIds)
    if (fresh.length === 0) return
    const first = fresh[0]
    setNewJob({ id: first.id, sgNumber: first.sgNumber, count: fresh.length })
    playNewJobChime()
    if (voiceOn) {
      speakNewJob(
        fresh.length > 1
          ? `${fresh.length} new jobs. First pickup ${shortPickupArea(first.pickupAddress)}, ${spokenFare(first.fareCents)} dollars.`
          : `New job. Pickup ${shortPickupArea(first.pickupAddress)}, ${spokenFare(first.fareCents)} dollars.`,
      )
    }
    showNewJobNotification(fresh, (job) => {
      setView('pickup')
      setHighlightJobId(job.id)
      setNewJob(null)
    }, available.length)
  }, [orders, ordersUpdatedAt, onDuty, voiceOn, enabledJobTypes, preferences, headingHome, gps])

  const enableNotifications = async () => {
    unlockNewJobSound(); requestAndroidNotifications()
    try {
      if ('Notification' in window && window.Notification.permission === 'default') {
        await window.Notification.requestPermission()
      }
    } catch {}
    setNotifStatus(notificationStatus())
  }

  // A job in progress (accepted / arrived / picked_up). Defined here,
  // above the GPS loop, because the loop runs for a job even off duty.
  const activeJobCount = orders.filter((o) =>
    ['accepted', 'arrived', 'picked_up'].includes(o.status),
  ).length
  const hasActiveJob = activeJobCount > 0

  // ---- GPS sharing ----
  // Shares the driver's position while On Duty OR while a job is in
  // progress. The old loop ran only while On Duty and the server
  // refused off-duty saves, so a driver who tapped Navigate to Google
  // Maps — which backgrounds this web app and freezes its timers —
  // stopped streaming entirely and the customer saw nothing. Fixes:
  //  - watchPosition instead of 10 s getCurrentPosition polling: the
  //    OS delivers fixes as they arrive, including after the app
  //    returns to the foreground.
  //  - A fresh fix is saved the moment the tab becomes visible again,
  //    so the map catches up after a Navigate trip instead of waiting
  //    for the next fix.
  //  - Screen wake lock while a job is active (re-acquired on becoming
  //    visible), so the screen — and the timers — stay alive en route.
  //  - Save failures are counted and shown after 3 in a row instead of
  //    being swallowed; the driver can see sharing is broken.
  //  - Remaining limit: a native Android foreground service would keep
  //    GPS alive while the app is fully backgrounded. This web app
  //    cannot do that, so a driver who leaves the app in the background
  //    for a long stretch may still stop streaming.
  useEffect(() => {
    const sharing = onDuty || hasActiveJob
    if (!sharing) {
      setGpsSharing(false)
      return undefined
    }
    if (!navigator.geolocation) {
      setGpsState('Location is not available on this device, so jobs cannot be sorted nearest first.')
      return undefined
    }
    let stopped = false
    let inFlight = false
    let failCount = 0
    let wakeLock = null
    setGpsSharing(true)
    setGpsFailures(0)

    const requestWakeLock = async () => {
      // Only while a job is active: holding the screen on all day
      // while merely On Duty would drain the battery for nothing.
      if (!hasActiveJob || !('wakeLock' in navigator)) return
      try {
        wakeLock = await navigator.wakeLock.request('screen')
      } catch {
        wakeLock = null // unsupported or refused — sharing continues
      }
    }

    const savePosition = (latitude, longitude) => {
      if (stopped || inFlight) return
      inFlight = true
      setGps({ lat: latitude, lng: longitude })
      saveDriverLocation(getToken(), latitude, longitude)
        .then(() => {
          inFlight = false
          failCount = 0
          setGpsFailures(0)
          setGpsState('')
        })
        .catch((err) => {
          inFlight = false
          if (stopped) return
          failCount += 1
          setGpsFailures(failCount)
          if (failCount >= 3) {
            setGpsState(
              `Location sharing is failing (${failCount} failed saves${err?.message ? `: ${err.message}` : ''}). The customer and admin may not see your live position — check your connection and location permission, then reopen the app.`,
            )
          }
        })
    }

    const onFix = (pos) => {
      if (stopped) return
      savePosition(pos.coords.latitude, pos.coords.longitude)
    }
    const onFixError = () => {
      if (stopped) return
      setGpsState('Location permission is off or no fix yet — jobs across Singapore still show, but cannot be sorted nearest first. Turn location on for nearest-pickup sorting.')
    }
    const watchId = navigator.geolocation.watchPosition(onFix, onFixError, {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 5000,
    })

    // Coming back to the app (e.g. after Navigate in Google Maps):
    // re-acquire the wake lock and save a fresh fix right away.
    const onVisibility = () => {
      if (document.visibilityState !== 'visible' || stopped) return
      requestWakeLock()
      if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => savePosition(pos.coords.latitude, pos.coords.longitude),
          () => {},
          { enableHighAccuracy: true, timeout: 10000 },
        )
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    requestWakeLock()

    return () => {
      stopped = true
      navigator.geolocation.clearWatch(watchId)
      document.removeEventListener('visibilitychange', onVisibility)
      setGpsSharing(false)
      if (wakeLock) {
        wakeLock.release().catch(() => {})
        wakeLock = null
      }
    }
  }, [onDuty, hasActiveJob])

  // ---- auth handlers ----

  const enterSignedIn = (data) => {
    const token = data.token
    const drv = normDriver(data.driver) || data.driver || null
    if (token) saveSession(token, drv)
    setDriver(drv)
    setVerifySkipped(false)
    setOtpMessage(data.emailVerification?.message || '')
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
    if (drv && drv.emailVerified === false) {
      setNotice('Please verify your email with the 6-digit code we sent you.')
    } else if (drv && drv.approved === false) {
      setNotice('Your account is waiting for approval from our staff. You\'ll be able to go on duty once approved.')
    }
    if (data.documentWarnings && data.documentWarnings.length) {
      setNotice(`Some documents did not upload — add them in Profile: ${data.documentWarnings.join(' ')}`)
    }
  }

  const handleRequestReset = async (loginId) => {
    await requestPasswordReset(loginId)
  }

  const handleCompleteReset = async (token, newPassword) => {
    await completePasswordReset(token, newPassword)
  }

  const handleVerifyOtp = async (code) => {
    const data = await verifyDriverEmailOtp(getToken(), code)
    const drv = normDriver(data.driver) || { ...driver, emailVerified: true }
    saveSession(getToken(), drv)
    setDriver(drv)
    setVerifySkipped(false)
    setNotice('Email verified. Thank you!')
  }

  const handleResendOtp = async () => sendDriverEmailOtp(getToken())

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
    setNewJob(null)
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
    // Unverified email cannot go online — bring back the verify screen.
    if (next && driver?.emailVerified === false) {
      setVerifySkipped(false)
      setNotice('Please verify your email first, then you can go online.')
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
      await acceptOrder(getToken(), order)
    } catch (err) {
      // Return the failure so the job card shows it inline where the
      // driver tapped; the page-top notice alone is off-screen after
      // scrolling and made Accept look dead. Refresh so a job that
      // was taken/cancelled disappears instead of failing repeatedly.
      setNotice(err.message)
      refreshOrders({ force: true }).catch(() => {})
      return { ok: false, message: err.message }
    }
    await refreshOrders({ force: true })
    setAcceptedBanner(`Job ${order.sgNumber || `#${order.id}`} accepted`)
    setHighlightJobId(order.id)
    setNewJob(null)
    setView('myjobs')
    return { ok: true }
  }

  const openAdminChat = (order) => {
    setChatOrderName(order?.sgNumber || '')
    setSidebarOpen(false)
    setView('admin')
  }

  // Staff approval: a missing flag (older saved session) counts as
  // approved, so existing drivers keep working.
  const isApproved = driver?.approved !== false

  // Staff suspension: a missing flag (older saved session) counts as
  // not suspended, so existing drivers keep working.
  const isSuspended = driver?.suspended === true
  const isEmailVerified = driver?.emailVerified !== false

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

  if (showResetPage) {
    return (
      <ResetPasswordScreen
        token={resetToken}
        onCompleteReset={handleCompleteReset}
        onGoLogin={() => { setShowResetPage(false); setView('login') }}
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
      return <ForgotScreen onRequestReset={handleRequestReset} onGoLogin={() => setView('login')} />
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

  if (signedIn && !isEmailVerified && !verifySkipped) {
    return (
      <VerifyEmailScreen
        email={driver?.email || ''}
        initialMessage={otpMessage}
        onVerify={handleVerifyOtp}
        onResend={handleResendOtp}
        onLater={() => setVerifySkipped(true)}
        onSignOut={() => handleLogout()}
      />
    )
  }

  const sidebarItems = [
    { key: 'pickup', label: 'Available' },
    { key: 'myjobs', label: 'My Jobs' },
    { key: 'recommend', label: 'Recommend' },
    { key: 'optimize', label: 'Optimize' },
    { key: 'history', label: 'History' },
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
          <RefreshButton />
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

      {/* Notification permission: one tap so new jobs can alert
          even when the app is in the background. */}
      {signedIn && notifStatus !== 'granted' && notifStatus !== 'unsupported' && (
        <div className="bg-amber-50 border-b border-amber-200">
          <div className="max-w-2xl mx-auto flex items-center justify-between gap-2 px-4 py-2">
            <span className="text-xs font-semibold text-amber-800">
              {notifStatus === 'denied'
                ? '🔕 Notifications blocked — allow them in browser settings so new jobs can alert you.'
                : '🔔 Turn on notifications so new jobs alert you.'}
            </span>
            {notifStatus === 'default' && (
              <button
                type="button"
                onClick={enableNotifications}
                className="rounded-full bg-brand-600 text-white px-3 py-1.5 text-xs font-bold shrink-0"
              >
                Enable notifications
              </button>
            )}
          </div>
        </div>
      )}

      {signedIn && !isEmailVerified && (
        <div className="bg-red-50 border-b border-red-200">
          <div className="max-w-2xl mx-auto flex items-center justify-between gap-2 px-4 py-2">
            <span className="text-xs font-semibold text-red-800">
              ✉️ Verify your email to go online and take jobs.
            </span>
            <button
              type="button"
              onClick={() => setVerifySkipped(false)}
              className="rounded-full bg-brand-600 text-white px-3 py-1.5 text-xs font-bold shrink-0"
            >
              Verify now
            </button>
          </div>
        </div>
      )}

      {/* New-job banner — on every tab while On Duty */}
      {newJob && onDuty && (
        <div className="sticky top-[52px] z-20 bg-brand-600 text-white">
          <div className="max-w-2xl mx-auto flex items-center justify-between gap-2 px-4 py-2.5">
            <span className="text-sm font-bold">
              🔔 {newJob.count > 1 ? `${newJob.count} new jobs!` : `New job! ${newJob.sgNumber || ''}`}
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

      {/* Live-location sharing indicator + failure warning. The customer
          tracking view only works while this is green. */}
      {signedIn && (
        <div className="px-4 pt-2 max-w-2xl mx-auto w-full">
          {gpsSharing && gpsFailures < 3 && (
            <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-1.5 text-xs text-green-700 font-semibold">
              ● Sharing location{hasActiveJob ? ' — customers can track active jobs live' : ''}
            </div>
          )}
          {gpsFailures >= 3 && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-semibold">
              ⚠ Location sharing is failing — the customer and admin may not see your live
              position. Check your connection and location permission, then reopen the app.
            </div>
          )}
        </div>
      )}

      <main className="flex-1 min-h-0">
        {(view === 'pickup' || view === 'recommend') && (
          <Pickup
            key={view}
            mode={view === 'recommend' ? 'recommend' : 'available'}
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
            activeJobCount={activeJobCount}
            highlightJobId={highlightJobId}
            onAccept={handleAccept}
            onRefresh={refreshOrders}
            ordersUpdatedAt={ordersUpdatedAt}
            ordersRefreshing={ordersRefreshing}
          />
        )}
        {(view === 'myjobs' || view === 'history') && (
          <Record
            key={view}
            initialTab={view === 'history' ? 'completed' : 'ongoing'}
            title={view === 'history' ? 'History' : 'My Jobs'}
            orders={orders}
            gps={gps}
            onChanged={refreshOrders}
            acceptedBanner={acceptedBanner}
            highlightJobId={highlightJobId}
            onOpenAdminChat={openAdminChat}
            onRefresh={refreshOrders}
          />
        )}
        {view === 'optimize' && (
          <Optimize orders={orders} gps={gps} onGoAvailable={() => goView('pickup')} onGoMyJobs={() => goView('myjobs')} />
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
                onClick={enableNotifications}
                className="w-full flex items-center justify-between rounded-lg border border-gray-300 px-3 py-2.5 text-sm font-semibold text-gray-700"
              >
                <span>🔔 New-job notifications</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                    notifStatus === 'granted'
                      ? 'bg-green-100 text-green-700'
                      : 'bg-gray-200 text-gray-600'
                  }`}
                >
                  {notificationStatusLabel(notifStatus)}
                </span>
              </button>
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

      {/* Bottom bar — Available / My Jobs / Recommend / Optimize /
          History (Jayson screenshot 2026-12-23). Wallet, Admin and
          Profile stay in the ≡ menu. */}
      <nav className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 z-20">
        <div className="max-w-2xl mx-auto grid grid-cols-5">
          {[
            { key: 'pickup', label: 'Available', icon: '☰' },
            { key: 'myjobs', label: 'My Jobs', icon: '💼' },
            { key: 'recommend', label: 'Recommend', icon: '⭐' },
            { key: 'optimize', label: 'Optimize', icon: '📍' },
            { key: 'history', label: 'History', icon: '🕐' },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => goView(t.key)}
              disabled={chatLocked}
              className={`py-2 text-[11px] font-semibold disabled:opacity-40 ${
                view === t.key ? 'text-gray-900' : 'text-gray-500'
              }`}
            >
              <span className={`block text-lg leading-tight ${t.key === 'recommend' ? 'text-base' : ''}`}>{t.icon}</span>
              {t.label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  )
}
