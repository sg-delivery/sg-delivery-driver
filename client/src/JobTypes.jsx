import { useEffect, useState } from 'react'
import { getDriverJobTypes, getToken, normJobTypes, saveDriverJobTypes } from './api'
import { ErrorBox } from './Auth'
import { VEHICLES } from './utils'

// My Job Types: "Any / All Jobs" master switch and ON/OFF for all ten
// vehicle types. Locked rows are dimmed. OFF choices persist (saved
// server-side per driver).

export default function JobTypes() {
  const [unlocked, setUnlocked] = useState([])
  const [enabled, setEnabled] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    getDriverJobTypes(getToken())
      .then((d) => {
        if (!alive) return
        const jt = normJobTypes(d)
        setUnlocked(jt.unlocked)
        setEnabled(jt.enabled)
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
  }, [])

  const persist = async (nextEnabled) => {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await saveDriverJobTypes(getToken(), nextEnabled)
      setNotice('Job types saved.')
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const toggle = (key) => {
    const next = enabled.includes(key)
      ? enabled.filter((k) => k !== key)
      : [...enabled, key]
    setEnabled(next)
    persist(next)
  }

  const allOn = VEHICLES.every((v) => enabled.includes(v.key))
  const toggleAll = () => {
    const next = allOn
      ? []
      : VEHICLES.filter((v) => unlocked.includes(v.key)).map((v) => v.key)
    setEnabled(next)
    persist(next)
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-4 pb-24 space-y-3">
      <h1 className="text-lg font-bold">My Job Types</h1>
      <p className="text-sm text-gray-600">
        Only jobs for vehicle types that are ON appear in Pickup. Turn a type OFF and it
        stays OFF until you turn it back on.
      </p>
      {error && <ErrorBox error={error} />}
      {notice && (
        <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">
          {notice}
        </div>
      )}
      {loading && <div className="text-sm text-gray-500">Loading job types…</div>}

      {!loading && (
        <>
          <div className="rounded-2xl bg-white border border-gray-200 p-4 flex items-center justify-between">
            <div>
              <div className="font-bold">Any / All Jobs</div>
              <div className="text-xs text-gray-500">Turn all unlocked types ON or OFF</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={allOn}
              onClick={toggleAll}
              disabled={saving}
              className={`w-12 h-7 rounded-full p-0.5 shrink-0 transition-colors ${
                allOn ? 'bg-brand-600' : 'bg-gray-300'
              }`}
            >
              <span
                className={`block w-6 h-6 rounded-full bg-white shadow transition-transform ${
                  allOn ? 'translate-x-5' : ''
                }`}
              />
            </button>
          </div>

          <div className="rounded-2xl bg-white border border-gray-200 divide-y divide-gray-100">
            {VEHICLES.map((v) => {
              const isUnlocked = unlocked.includes(v.key)
              const isOn = enabled.includes(v.key)
              return (
                <div
                  key={v.key}
                  className={`flex items-center justify-between px-4 py-3 ${isUnlocked ? '' : 'opacity-50'}`}
                >
                  <div>
                    <div className="text-sm font-semibold">{v.label}</div>
                    {!isUnlocked && (
                      <div className="text-xs text-gray-500">
                        Locked — your admin or subagent can unlock this type for you
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isOn}
                    onClick={() => toggle(v.key)}
                    disabled={!isUnlocked || saving}
                    className={`w-12 h-7 rounded-full p-0.5 shrink-0 transition-colors ${
                      isOn ? 'bg-brand-600' : 'bg-gray-300'
                    } disabled:opacity-60`}
                  >
                    <span
                      className={`block w-6 h-6 rounded-full bg-white shadow transition-transform ${
                        isOn ? 'translate-x-5' : ''
                      }`}
                    />
                  </button>
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}
