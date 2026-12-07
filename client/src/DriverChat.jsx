import { useCallback, useEffect, useRef, useState } from 'react'
import {
  getDriverAdminChat,
  getToken,
  listOrderMessages,
  normMessage,
  sendDriverAdminMessage,
  sendOrderMessage,
  uploadDriverAdminPhoto,
} from './api'
import { formatDateTime } from './utils'

// Reads a chosen file as a data URL (base64) for upload.
function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('That photo could not be read. Please choose it again.'))
    reader.readAsDataURL(file)
  })
}

// Message Admin chat — fixed panel: header pinned at top, message box
// pinned at bottom, only the messages scroll. NO intro paragraph.
// Automatic replies appear as plain "Admin" with NO AI label — drivers
// must not be told the AI replies.
// While a message is unsent / sending / awaiting reply, navigation is
// locked and a "Leave chat" bar is the one deliberate way out.

export default function DriverChat({ onLeave, onLockChange, orderName }) {
  const [messages, setMessages] = useState([])
  const [body, setBody] = useState('')
  const [photoFile, setPhotoFile] = useState(null)
  const [photoName, setPhotoName] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const bottomRef = useRef(null)
  const fileRef = useRef(null)

  const load = useCallback(async () => {
    try {
      const data = await getDriverAdminChat(getToken())
      const raw = Array.isArray(data.messages) ? data.messages : Array.isArray(data) ? data : []
      setMessages(raw.map(normMessage).filter(Boolean))
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  // Poll so a reply that arrives in the background (the server now
  // answers first and generates its reply after) shows up without
  // leaving and reopening the chat.
  useEffect(() => {
    const t = setInterval(load, 10000)
    return () => clearInterval(t)
  }, [load])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages])

  // Locked while a message is sending / awaiting a reply.
  const locked = sending
  useEffect(() => {
    onLockChange?.(locked)
  }, [locked, onLockChange])

  const send = async (e) => {
    e.preventDefault()
    const text = body.trim()
    if ((!text && !photoName) || sending) return
    setBody('')
    setSending(true)
    setError('')
    // Photo attach: a chosen photo is really uploaded (uploadDriverAdminPhoto)
    // and stored on the message with photo_path — never a text line. The
    // automatic assistant cannot view photos and flags it for the admin
    // (server-side). The pending bubble below is local only; the reload
    // after sending shows the real message with its photo.
    const pendingBody = photoName
      ? `${text ? `${text}\n` : ''}[Photo: ${photoName}]`
      : text
    const file = photoFile
    setPhotoFile(null)
    setPhotoName('')
    try {
      setMessages((prev) => [
        ...prev,
        { id: `pending-${Date.now()}`, sender: 'driver', body: pendingBody, createdAt: new Date().toISOString(), pending: true },
      ])
      if (file) {
        const dataUrl = await readFileAsDataUrl(file)
        await uploadDriverAdminPhoto(getToken(), dataUrl, file.name, text)
      } else {
        await sendDriverAdminMessage(getToken(), text)
      }
      await load()
    } catch (err) {
      setError(err.message)
      setMessages((prev) => prev.filter((m) => !m.pending))
      setBody(text)
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="h-[100dvh] flex flex-col bg-gray-100 overflow-hidden">
      {/* Pinned header */}
      <header className="shrink-0 bg-white border-b border-gray-200 px-4 py-3 flex items-center gap-3 z-10">
        <button
          type="button"
          onClick={onLeave}
          disabled={locked}
          className="text-brand-600 font-bold text-lg disabled:opacity-40"
          aria-label="Back"
        >
          ‹
        </button>
        <div className="flex-1">
          <div className="font-bold">Message Admin</div>
          <div className="text-xs text-gray-500">
            {orderName ? `About order ${orderName}` : 'SG Delivery support'}
          </div>
        </div>
      </header>

      {/* Leave-chat bar — the one way out while navigation is locked */}
      {locked && (
        <div className="shrink-0 bg-amber-50 border-b border-amber-200 px-4 py-2 flex items-center justify-between gap-3">
          <span className="text-xs text-amber-800">
            Your message is sending — navigation is paused for a moment.
          </span>
          <button
            type="button"
            onClick={onLeave}
            className="shrink-0 rounded-full bg-amber-600 px-3 py-1 text-xs font-semibold text-white"
          >
            Leave chat
          </button>
        </div>
      )}

      {/* Messages — the only scrolling area */}
      <div className="flex-1 min-h-0 overflow-y-auto nice-scroll px-4 py-4 space-y-3">
        {loading && <div className="text-sm text-gray-500">Loading conversation…</div>}
        {!loading && messages.length === 0 && (
          <div className="rounded-2xl bg-white border border-gray-200 p-4 text-sm text-gray-600">
            Ask about an order, a payment, or your account. The admin will reply here.
          </div>
        )}
        {messages.map((m, i) => {
          if (m.sender === 'driver') {
            return (
              <div key={m.id || i} className="flex justify-end">
                <div
                  className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${
                    m.pending ? 'bg-brand-300 text-white opacity-70' : 'bg-brand-600 text-white'
                  }`}
                >
                  {m.photoUrl && (
                    <img src={m.photoUrl} alt="Photo sent to admin" className="rounded-xl max-w-full mb-1" />
                  )}
                  {m.body && <div className="whitespace-pre-wrap break-words">{m.body}</div>}
                  {m.createdAt && (
                    <div className="text-[10px] opacity-70 mt-0.5">{formatDateTime(m.createdAt)}</div>
                  )}
                </div>
              </div>
            )
          }
          return (
            <div key={m.id || i} className="flex justify-start">
              <div className="max-w-[80%] rounded-2xl bg-white border border-gray-200 px-3 py-2 text-sm">
                <div className="text-[11px] font-semibold text-gray-500 mb-0.5">Admin</div>
                <div className="whitespace-pre-wrap break-words">{m.body}</div>
                {m.createdAt && (
                  <div className="text-[10px] text-gray-400 mt-0.5">{formatDateTime(m.createdAt)}</div>
                )}
              </div>
            </div>
          )
        })}
        <div ref={bottomRef} />
      </div>

      {error && (
        <div className="shrink-0 px-4 pb-1 text-sm text-red-600">{error}</div>
      )}
      {photoName && (
        <div className="shrink-0 px-4 pb-1 text-xs text-gray-600">
          Photo attached: {photoName} — the admin will see it. The automatic assistant cannot
          view photos, so it will flag this for the admin.
          <button
            type="button"
            onClick={() => { setPhotoFile(null); setPhotoName('') }}
            className="ml-2 font-semibold text-red-600"
          >
            Remove
          </button>
        </div>
      )}

      {/* Pinned message box */}
      <form onSubmit={send} className="shrink-0 bg-white border-t border-gray-200 px-4 py-3 flex gap-2 items-center">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) { setPhotoFile(f); setPhotoName(f.name) }
            e.target.value = ''
          }}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="shrink-0 rounded-full border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700"
          aria-label="Attach a photo"
        >
          📷
        </button>
        <input
          type="text"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Type your message…"
          maxLength={1000}
          className="flex-1 min-w-0 rounded-full border border-gray-300 px-4 py-2.5 text-sm outline-none focus:border-brand-500"
        />
        <button
          type="submit"
          disabled={sending || (!body.trim() && !photoName)}
          className="shrink-0 rounded-full bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
        >
          {sending ? 'Sending…' : 'Send'}
        </button>
      </form>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Live chat for one order (customer ↔ driver), shown inside the Record
// working card. Same fixed-panel rules as the admin chat, but inline.
// ---------------------------------------------------------------------------

export function OrderChat({ orderId, onClose }) {
  const [messages, setMessages] = useState([])
  const [body, setBody] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const bottomRef = useRef(null)

  const load = useCallback(async () => {
    try {
      const data = await listOrderMessages(getToken(), orderId)
      const raw = Array.isArray(data.messages) ? data.messages : Array.isArray(data) ? data : []
      setMessages(raw.map(normMessage).filter(Boolean))
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [orderId])

  useEffect(() => {
    load()
    const t = setInterval(load, 15000)
    return () => clearInterval(t)
  }, [load])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages])

  const send = async (e) => {
    e.preventDefault()
    if (!body.trim() || sending) return
    const text = body.trim()
    setBody('')
    setSending(true)
    setError('')
    try {
      setMessages((prev) => [
        ...prev,
        { id: `pending-${Date.now()}`, sender: 'driver', body: text, createdAt: new Date().toISOString(), pending: true },
      ])
      await sendOrderMessage(getToken(), orderId, text)
      await load()
    } catch (err) {
      setError(err.message)
      setMessages((prev) => prev.filter((m) => !m.pending))
      setBody(text)
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50 mt-3 overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 border-b border-gray-200 bg-white">
        <span className="text-sm font-bold">Live chat — customer</span>
        <button type="button" onClick={onClose} className="text-sm font-semibold text-brand-600">
          Close
        </button>
      </div>
      <div className="max-h-64 overflow-y-auto nice-scroll px-3 py-3 space-y-2">
        {loading && <div className="text-sm text-gray-500">Loading messages…</div>}
        {!loading && messages.length === 0 && (
          <div className="text-sm text-gray-500">No messages yet. Say hello to the customer.</div>
        )}
        {messages.map((m, i) => (
          <div key={m.id || i} className={`flex ${m.sender === 'driver' ? 'justify-end' : 'justify-start'}`}>
            <div
              className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${
                m.sender === 'driver' ? 'bg-brand-600 text-white' : 'bg-white border border-gray-200'
              }`}
            >
              <div className="whitespace-pre-wrap break-words">{m.body}</div>
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      {error && <div className="px-3 pb-1 text-sm text-red-600">{error}</div>}
      <form onSubmit={send} className="flex gap-2 px-3 py-2 bg-white border-t border-gray-200">
        <input
          type="text"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Message the customer…"
          maxLength={1000}
          className="flex-1 min-w-0 rounded-full border border-gray-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
        />
        <button
          type="submit"
          disabled={sending || !body.trim()}
          className="rounded-full bg-brand-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          Send
        </button>
      </form>
    </div>
  )
}
