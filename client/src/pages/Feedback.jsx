import { useState } from 'react'
import { getToken, submitDriverFeedback } from './api'
import { formatDate, shortArea } from './utils'

// Driver feedback — structured feedback to the staff: an optional 1-5
// star rating, a required message, and an optional completed job.
// Sent with submitDriverFeedback; the staff read it from
// delivery_feedback in the Staff app. A failed submit keeps the
// message so the driver can retry.

export default function Feedback({ orders }) {
  const completed = (orders || []).filter((o) => o.status === 'delivered')
  const [rating, setRating] = useState(0)
  const [message, setMessage] = useState('')
  const [orderId, setOrderId] = useState('')
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')

  const canSubmit = message.trim().length > 0 && !sending

  const handleSubmit = async () => {
    if (!canSubmit) return
    setError('')
    setSending(true)
    try {
      await submitDriverFeedback(getToken(), rating || null, message.trim(), orderId || null)
      setRating(0)
      setMessage('')
      setOrderId('')
      setDone(true)
    } catch (err) {
      // Keep the message (and rating / job) so it can be retried.
      setError(err.message || 'Could not send your feedback. Please try again.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
      <h1 className="text-lg font-bold">Feedback</h1>
      <p className="text-sm text-gray-500">
        Tell the admin what is working, what is not, or what could be better. Your feedback goes straight to the staff.
      </p>

      {done && (
        <div className="rounded-2xl bg-green-50 border border-green-200 p-5">
          <div className="font-bold text-green-800">Thanks — your feedback is sent.</div>
          <p className="text-sm text-green-700 mt-1">
            The admin will read it. You can send more feedback any time.
          </p>
          <button
            type="button"
            onClick={() => setDone(false)}
            className="mt-3 rounded-lg bg-green-600 px-4 py-2 text-sm font-semibold text-white"
          >
            Send more feedback
          </button>
        </div>
      )}

      {!done && (
        <div className="rounded-2xl bg-white border border-gray-200 p-5 space-y-4">
          <div>
            <label className="block text-sm font-semibold text-gray-700 mb-1">
              How is it going? <span className="font-normal text-gray-400">(optional)</span>
            </label>
            <div className="flex items-center gap-1" role="radiogroup" aria-label="Star rating">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setRating(n)}
                  aria-label={`${n} star${n > 1 ? 's' : ''}`}
                  aria-checked={rating === n}
                  role="radio"
                  className={`text-3xl leading-none px-0.5 ${
                    rating >= n ? 'text-amber-500' : 'text-gray-300'
                  }`}
                >
                  ★
                </button>
              ))}
              {rating > 0 && (
                <button
                  type="button"
                  onClick={() => setRating(0)}
                  className="ml-2 text-xs font-semibold text-gray-500 underline"
                >
                  Clear rating
                </button>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="feedback-job" className="block text-sm font-semibold text-gray-700 mb-1">
              About a job <span className="font-normal text-gray-400">(optional)</span>
            </label>
            <select
              id="feedback-job"
              value={orderId}
              onChange={(e) => setOrderId(e.target.value)}
              className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-800"
            >
              <option value="">No specific job</option>
              {completed.map((o) => (
                <option key={o.sgNumber || o.id} value={o.sgNumber || o.id}>
                  {o.sgNumber || 'Job'} · {formatDate(o.createdAt)} · {shortArea(o.pickupAddress)} → {shortArea(o.dropoffAddress)}
                </option>
              ))}
            </select>
            {completed.length === 0 && (
              <p className="text-xs text-gray-400 mt-1">No completed jobs yet — you can still send general feedback.</p>
            )}
          </div>

          <div>
            <label htmlFor="feedback-message" className="block text-sm font-semibold text-gray-700 mb-1">
              Your feedback
            </label>
            <textarea
              id="feedback-message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={2000}
              rows={5}
              placeholder="Tell the admin what is working, what is not, or what could be better…"
              className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm text-gray-800"
            />
            <p className="text-xs text-gray-400 mt-1 text-right">{message.length}/2000</p>
          </div>

          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-800">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={handleSubmit}
            disabled={!canSubmit}
            className="w-full rounded-lg bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-40"
          >
            {sending ? 'Sending…' : 'Send feedback'}
          </button>
        </div>
      )}
    </div>
  )
}
