import { useEffect, useState } from 'react'
import { getDriverSupportInbox, getToken, setDriverDuty } from './api'
import { fmtCents, formatDateTime, statusLabel, vehicleLabel } from './utils'

// Help Center — dark page. "How can we help?" with five rows:
// Need help with Order?, Rider Support, Pause Request, Support Inbox, FAQ.

const RIDER_SUPPORT_TOPICS = [
  {
    title: 'Accident and Equipment issues',
    body: 'If you are in an accident, make sure you are safe first, then call the emergency services if anyone is hurt. Report the accident to the admin through Message Admin with the order number, photos and what happened. Do not move the goods until the admin advises.',
  },
  {
    title: 'Wallet and Payroll',
    body: 'Your earnings are shown in Wallet. You keep 85% of each fare minus S$0.50; the platform keeps 15% plus S$0.50, and your subagent (if any) receives 5% of the fare. Cash out to your saved Singapore bank from Wallet — the admin approves it and it shows as Pending, Paid or Rejected.',
  },
  {
    title: 'Compliance and Benefits',
    body: 'Your pay split on every completed order: you keep 85% of the fare minus S$0.50. The platform keeps 15% plus S$0.50 and your subagent receives 5% of the fare. Statements in Wallet show the breakdown for each day, week or month, including the CPF withholding line for your records.',
  },
  {
    title: 'My documents',
    body: 'Your driving licences and vehicle details are on your Profile under Driver details. To update them, use "Request a profile change" (Message Admin) and the admin will update your record.',
  },
  {
    title: 'Session Issues',
    body: 'If you are signed out unexpectedly, sign in again with your phone number or email and password. If the app says your account was not found, your account may have been removed — contact the admin. If a job does not show, check you are On Duty and that its vehicle type is ON in My Job Types.',
  },
  {
    title: 'Rider Mental Well-being',
    body: 'Driving long hours is tiring. Take breaks, stay hydrated, and use Pause Request below to go offline when you need to rest. If you are struggling, talk to someone you trust or contact the admin — there is no penalty for pausing.',
  },
  {
    title: 'Leave us your feedback',
    body: 'Tell the admin what is working and what is not through Message Admin. Your feedback goes straight to the admin inbox.',
  },
]

const FAQ = [
  {
    q: 'Why can I not see any jobs?',
    a: 'Jobs across Singapore appear while you are On Duty, nearest pickup first when GPS is on, and only for vehicle types that are ON in My Job Types. Check the duty pill, My Job Types, Order Preferences and Heading Home. Jobs also need to be searching — taken jobs do not show in Pickup.',
  },
  {
    q: 'How many jobs can I take at once?',
    a: 'You can have up to 3 active jobs at once. Accepted, at-pickup and picked-up jobs count. Complete or cancel one in My Jobs before accepting a fourth.',
  },
  {
    q: 'How do I get paid?',
    a: 'You keep 85% of each fare minus S$0.50. Your available balance is in Wallet. Cash out to your saved Singapore bank; the admin approves the withdrawal.',
  },
  {
    q: 'Do I have to take a photo?',
    a: 'Yes — a photo of the item at pickup is required before you head to the drop-off, and a proof-of-delivery photo is required before a delivery can be completed. The customer sees both photos in My Orders.',
  },
  {
    q: 'What is Message Admin?',
    a: 'A chat with the admin from the Admin tab. The admin (or the automatic assistant) replies there. If you attach a photo, the assistant cannot view it and flags it for the admin.',
  },
  {
    q: 'Why did my job type turn OFF?',
    a: 'Your admin or subagent can lock a vehicle type for you. Locked types show as Locked in My Job Types and cannot be turned on until they unlock it.',
  },
]

export default function HelpCenter({ orders, onOpenAdminChat, onGoOffline, onBack }) {
  const [section, setSection] = useState('home') // home | order | support | inbox | faq
  const [topic, setTopic] = useState(null)
  const [faqOpen, setFaqOpen] = useState(null)
  const [inbox, setInbox] = useState([])
  const [inboxLoading, setInboxLoading] = useState(false)
  const [inboxError, setInboxError] = useState('')
  const [pauseBusy, setPauseBusy] = useState(false)
  const [pauseNotice, setPauseNotice] = useState('')

  const activeOrders = (orders || []).filter((o) =>
    ['searching', 'accepted', 'arrived', 'picked_up'].includes(o.status),
  )
  const pastOrders = (orders || []).filter((o) =>
    ['delivered', 'cancelled'].includes(o.status),
  )

  useEffect(() => {
    if (section !== 'inbox') return
    let alive = true
    setInboxLoading(true)
    getDriverSupportInbox(getToken())
      .then((d) => {
        if (!alive) return
        const raw = Array.isArray(d.conversations)
          ? d.conversations
          : Array.isArray(d.inbox)
            ? d.inbox
            : Array.isArray(d)
              ? d
              : []
        setInbox(raw)
      })
      .catch((err) => {
        if (alive) setInboxError(err.message)
      })
      .finally(() => {
        if (alive) setInboxLoading(false)
      })
    return () => {
      alive = false
    }
  }, [section])

  const doPause = async () => {
    setPauseBusy(true)
    setPauseNotice('')
    try {
      await setDriverDuty(getToken(), false)
      setPauseNotice('You are now offline. Take a break — go Online again when you are ready.')
      onGoOffline?.()
    } catch (err) {
      setPauseNotice(err.message)
    } finally {
      setPauseBusy(false)
    }
  }

  const rows = [
    { key: 'order', label: 'Need help with Order?', sub: 'Active orders and past deliveries' },
    { key: 'support', label: 'Rider Support', sub: 'Accidents, wallet, documents and more' },
    { key: 'pause', label: 'Pause Request', sub: 'Go offline and take a break' },
    { key: 'inbox', label: 'Support Inbox', sub: 'Your Message Admin conversations' },
    { key: 'faq', label: 'FAQ', sub: 'Jobs, pay, photos and Message Admin' },
  ]

  return (
    <div className="min-h-[100dvh] bg-gray-900 text-white">
      <div className="max-w-2xl mx-auto px-4 py-5 pb-24">
        <div className="flex items-center justify-between">
          <button type="button" onClick={onBack} className="text-sm font-semibold text-orange-400">
            ‹ Back
          </button>
          <div className="text-xs text-gray-400">Help Center</div>
        </div>

        {section === 'home' && (
          <>
            <h1 className="text-2xl font-bold mt-4">How can we help?</h1>
            <p className="text-sm text-gray-400 mt-1">
              Choose a topic below. For anything about a specific order, start with
              "Need help with Order?".
            </p>
            <div className="mt-5 space-y-2">
              {rows.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => setSection(r.key)}
                  className="w-full flex items-center justify-between rounded-2xl bg-gray-800 border border-gray-700 px-4 py-4 text-left"
                >
                  <span>
                    <span className="block font-bold">{r.label}</span>
                    <span className="block text-xs text-gray-400 mt-0.5">{r.sub}</span>
                  </span>
                  <span className="text-gray-500">›</span>
                </button>
              ))}
            </div>
          </>
        )}

        {section === 'order' && (
          <>
            <button type="button" onClick={() => setSection('home')} className="text-sm font-semibold text-orange-400 mt-4">
              ‹ All help topics
            </button>
            <h1 className="text-xl font-bold mt-3">Need help with Order?</h1>
            <p className="text-sm text-gray-400 mt-1">
              Pick an order to open the Message Admin chat about it.
            </p>
            <h2 className="font-bold mt-5 mb-2">Active orders</h2>
            {activeOrders.length === 0 && (
              <div className="text-sm text-gray-400">No active orders right now.</div>
            )}
            <div className="space-y-2">
              {activeOrders.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => onOpenAdminChat(o)}
                  className="w-full rounded-2xl bg-gray-800 border border-gray-700 px-4 py-3 text-left"
                >
                  <div className="flex justify-between">
                    <span className="font-bold">{o.sgNumber}</span>
                    <span className="text-xs text-gray-400">{statusLabel(o.status)}</span>
                  </div>
                  <div className="text-sm text-gray-300 mt-0.5">
                    {vehicleLabel(o.vehicle)} · {fmtCents(o.fareCents)}
                  </div>
                </button>
              ))}
            </div>
            <h2 className="font-bold mt-5 mb-2">Past deliveries</h2>
            {pastOrders.length === 0 && (
              <div className="text-sm text-gray-400">No past deliveries yet.</div>
            )}
            <div className="space-y-2">
              {pastOrders.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => onOpenAdminChat(o)}
                  className="w-full rounded-2xl bg-gray-800 border border-gray-700 px-4 py-3 text-left"
                >
                  <div className="flex justify-between">
                    <span className="font-bold">{o.sgNumber}</span>
                    <span className="text-xs text-gray-400">{statusLabel(o.status)}</span>
                  </div>
                  <div className="text-sm text-gray-300 mt-0.5">
                    {vehicleLabel(o.vehicle)} · {fmtCents(o.fareCents)}
                    {o.createdAt ? ` · ${formatDateTime(o.createdAt)}` : ''}
                  </div>
                </button>
              ))}
            </div>
          </>
        )}

        {section === 'support' && (
          <>
            <button type="button" onClick={() => { setSection('home'); setTopic(null) }} className="text-sm font-semibold text-orange-400 mt-4">
              ‹ All help topics
            </button>
            <h1 className="text-xl font-bold mt-3">Rider Support</h1>
            {!topic ? (
              <div className="mt-4 space-y-2">
                {RIDER_SUPPORT_TOPICS.map((t) => (
                  <button
                    key={t.title}
                    type="button"
                    onClick={() => setTopic(t)}
                    className="w-full flex items-center justify-between rounded-2xl bg-gray-800 border border-gray-700 px-4 py-4 text-left"
                  >
                    <span className="font-bold text-sm">{t.title}</span>
                    <span className="text-gray-500">›</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="mt-4 rounded-2xl bg-gray-800 border border-gray-700 p-4">
                <button type="button" onClick={() => setTopic(null)} className="text-sm font-semibold text-orange-400">
                  ‹ Rider Support
                </button>
                <h2 className="font-bold text-lg mt-2">{topic.title}</h2>
                <p className="text-sm text-gray-300 mt-2 leading-relaxed">{topic.body}</p>
              </div>
            )}
          </>
        )}

        {section === 'pause' && (
          <>
            <button type="button" onClick={() => setSection('home')} className="text-sm font-semibold text-orange-400 mt-4">
              ‹ All help topics
            </button>
            <h1 className="text-xl font-bold mt-3">Pause Request</h1>
            <p className="text-sm text-gray-400 mt-1">
              Need a break? Pausing takes you offline so no new jobs are offered. Your ongoing
              job (if any) is not affected.
            </p>
            {pauseNotice && (
              <div className="mt-4 rounded-lg bg-gray-800 border border-gray-700 px-3 py-2 text-sm">
                {pauseNotice}
              </div>
            )}
            <button
              type="button"
              onClick={doPause}
              disabled={pauseBusy}
              className="mt-4 w-full rounded-lg bg-brand-600 py-3 text-sm font-semibold text-white disabled:opacity-50"
            >
              {pauseBusy ? 'Pausing…' : 'Pause — go offline'}
            </button>
          </>
        )}

        {section === 'inbox' && (
          <>
            <button type="button" onClick={() => setSection('home')} className="text-sm font-semibold text-orange-400 mt-4">
              ‹ All help topics
            </button>
            <h1 className="text-xl font-bold mt-3">Support Inbox</h1>
            <p className="text-sm text-gray-400 mt-1">
              Your Message Admin conversations. Tap a case to continue it.
            </p>
            {inboxLoading && <div className="text-sm text-gray-400 mt-4">Loading cases…</div>}
            {inboxError && <div className="text-sm text-red-400 mt-4">{inboxError}</div>}
            {!inboxLoading && !inboxError && inbox.length === 0 && (
              <div className="text-sm text-gray-400 mt-4">No support cases yet.</div>
            )}
            <div className="mt-4 space-y-2">
              {inbox.map((c, i) => {
                const id = c.id ?? c.conversation_id ?? c.conversationId ?? `case-${i}`
                const orderId = c.order_id ?? c.orderId ?? c.order_number ?? c.orderNumber ?? ''
                const status = c.status || 'Open'
                const last = c.last_message ?? c.lastMessage ?? c.preview ?? ''
                const updated = c.updated_at ?? c.updatedAt ?? c.created_at ?? c.createdAt ?? ''
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onOpenAdminChat(null)}
                    className="w-full rounded-2xl bg-gray-800 border border-gray-700 px-4 py-3 text-left"
                  >
                    <div className="flex justify-between gap-2">
                      <span className="font-bold text-sm">Case {String(id).slice(0, 8)}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                          status === 'Needs admin' ? 'bg-amber-500/20 text-amber-300' : 'bg-green-500/20 text-green-300'
                        }`}
                      >
                        {status === 'Needs admin' ? 'Needs admin' : 'Open'}
                      </span>
                    </div>
                    {orderId && <div className="text-xs text-gray-400 mt-0.5">Order ID: {orderId}</div>}
                    {last && <div className="text-sm text-gray-300 mt-1 truncate">{last}</div>}
                    {updated && <div className="text-xs text-gray-500 mt-0.5">{formatDateTime(updated)}</div>}
                  </button>
                )
              })}
            </div>
          </>
        )}

        {section === 'faq' && (
          <>
            <button type="button" onClick={() => setSection('home')} className="text-sm font-semibold text-orange-400 mt-4">
              ‹ All help topics
            </button>
            <h1 className="text-xl font-bold mt-3">FAQ</h1>
            <div className="mt-4 space-y-2">
              {FAQ.map((f, i) => (
                <div key={i} className="rounded-2xl bg-gray-800 border border-gray-700 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setFaqOpen(faqOpen === i ? null : i)}
                    className="w-full flex items-center justify-between px-4 py-3 text-left"
                  >
                    <span className="font-bold text-sm">{f.q}</span>
                    <span className="text-gray-500">{faqOpen === i ? '−' : '+'}</span>
                  </button>
                  {faqOpen === i && (
                    <p className="px-4 pb-4 text-sm text-gray-300 leading-relaxed">{f.a}</p>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
