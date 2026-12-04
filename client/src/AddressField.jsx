import { useEffect, useRef, useState } from 'react'
import { searchAddress, reverseGeocode, normAddressResult, photonSearchDirect, nominatimReverseDirect } from './api'

// Address field with live suggestions (250ms debounce, keyboard navigation).
// Always offers "Use this address as typed" on drop-off; on pickup only when
// no suggestion matches. GPS button fills the field from the device location.

export default function AddressField({
  label,
  value,
  onChange,
  placeholder,
  alwaysOfferTyped = false,
  disabled = false,
}) {
  const [query, setQuery] = useState(value?.address || '')
  const [results, setResults] = useState([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [loading, setLoading] = useState(false)
  const [gpsState, setGpsState] = useState('')
  const boxRef = useRef(null)
  const debounceRef = useRef(null)
  const lastQueryRef = useRef('')
  // Guards against out-of-order search replies: only the newest search may
  // update the list. Without this, a slow reply for an earlier, shorter
  // query lands after the good results and wipes them — the suggestion
  // flashes up, then vanishes while the customer is still typing.
  const searchIdRef = useRef(0)
  // The query that produced the suggestions currently on screen.
  const resultsQueryRef = useRef('')

  // Keep the input in sync when the parent sets the address (e.g. Swap, GPS).
  useEffect(() => {
    setQuery(value?.address || '')
  }, [value?.address])

  useEffect(() => {
    const onDocClick = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  const runSearch = async (q) => {
    const trimmed = q.trim()
    if (trimmed.length < 2) {
      setResults([])
      resultsQueryRef.current = ''
      setLoading(false)
      return
    }
    const myId = ++searchIdRef.current
    const isLatest = () => myId === searchIdRef.current
    setLoading(true)
    // Ask the server and Photon at the same time. The server (OneMap, once
    // configured) is authoritative, but it is slow from the hosting server,
    // so Photon answers straight from the phone and shows first. Waiting
    // for the server first is what made the list appear late and then vanish
    // when a slower reply for an earlier query landed afterwards.
    const [serverRes, directRes] = await Promise.allSettled([
      searchAddress(trimmed),
      photonSearchDirect(trimmed),
    ])
    // A newer search has started since — this reply is stale, ignore it.
    if (!isLatest()) return
    const seen = new Set()
    const merged = []
    const pushAll = (list) => {
      for (const r of list) {
        const n = normAddressResult(r)
        if (!n || !n.title) continue
        const key = `${n.title}|${n.lat ?? ''}|${n.lng ?? ''}`
        if (seen.has(key)) continue
        seen.add(key)
        merged.push(n)
      }
    }
    const serverList =
      serverRes.status === 'fulfilled'
        ? Array.isArray(serverRes.value?.results)
          ? serverRes.value.results
          : Array.isArray(serverRes.value)
            ? serverRes.value
            : []
        : []
    const directList =
      directRes.status === 'fulfilled' && Array.isArray(directRes.value) ? directRes.value : []
    pushAll(serverList)
    pushAll(directList)
    if (merged.length > 0) {
      resultsQueryRef.current = trimmed
      setResults(merged)
    } else if (
      resultsQueryRef.current &&
      trimmed.toLowerCase().startsWith(resultsQueryRef.current.toLowerCase())
    ) {
      // Still typing the same address forward and the longer text has no
      // match yet — keep the last good suggestions on screen instead of
      // flashing back to "Use as typed". They stay until the customer taps
      // one or places the order.
    } else {
      resultsQueryRef.current = ''
      setResults([])
    }
    setLoading(false)
  }

  const handleInput = (text) => {
    setQuery(text)
    setOpen(true)
    setActive(0)
    // Typing clears any previously chosen coordinates.
    onChange({ address: text, lat: null, lng: null })
    if (debounceRef.current) clearTimeout(debounceRef.current)
    lastQueryRef.current = text
    debounceRef.current = setTimeout(() => runSearch(text), 250)
  }

  const typedOption = { typed: true, title: query.trim(), detail: 'Use this address as typed' }
  const showTyped =
    alwaysOfferTyped ? query.trim().length > 0 : query.trim().length > 0 && results.length === 0
  const options = [...(showTyped ? [typedOption] : []), ...results]

  const choose = (opt) => {
    if (!opt) return
    if (opt.typed) {
      onChange({ address: opt.title, lat: null, lng: null })
      setQuery(opt.title)
    } else {
      onChange({ address: opt.title, lat: opt.lat, lng: opt.lng })
      setQuery(opt.title)
    }
    setOpen(false)
    setResults([])
  }

  const onKeyDown = (e) => {
    if (!open || options.length === 0) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') setOpen(true)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(a + 1, options.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      choose(options[active])
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  const useCurrentLocation = () => {
    if (!navigator.geolocation) {
      setGpsState('Location is not available on this device.')
      return
    }
    setGpsState('Getting your location…')
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords
        try {
          const data = await reverseGeocode(latitude, longitude)
          let address = data?.address || data?.display_name || ''
          // Server reverse lookup is blocked from the hosting server — ask
          // Nominatim directly from the phone before falling back.
          if (!address || data?.geocodeFailed) {
            const direct = await nominatimReverseDirect(latitude, longitude)
            if (direct?.address) address = direct.address
          }
          const finalAddress = address || 'Current location'
          onChange({ address: finalAddress, lat: latitude, lng: longitude })
          setQuery(finalAddress)
          setGpsState('')
        } catch {
          // GPS failure still saves the coordinates so the fare stays exact.
          onChange({ address: 'Current location', lat: latitude, lng: longitude })
          setQuery('Current location')
          setGpsState('Saved your coordinates (address lookup failed).')
        }
      },
      () => setGpsState('Could not get your location. Check location permission and try again.'),
      { enableHighAccuracy: true, timeout: 10000 },
    )
  }

  return (
    <div ref={boxRef} className="relative">
      <label className="block text-xs font-semibold text-gray-500 mb-1">{label}</label>
      <input
        type="text"
        value={query}
        onChange={(e) => handleInput(e.target.value)}
        onFocus={() => {
          setOpen(true)
          if (query.trim().length >= 2 && results.length === 0 && !loading) runSearch(query)
        }}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:bg-gray-100"
      />
      {open && query.trim().length >= 2 && (
        <div className="absolute z-30 left-0 right-0 mt-1 max-h-64 overflow-y-auto nice-scroll rounded-lg border border-gray-200 bg-white shadow-lg">
          {loading && (
            <div className="px-3 py-2 text-sm text-gray-500">Searching…</div>
          )}
          {!loading && options.length === 0 && (
            <div className="px-3 py-2 text-sm text-gray-500">No matches — type the full address.</div>
          )}
          {options.map((opt, i) => (
            <button
              key={`${opt.typed ? 'typed' : opt.title}-${i}`}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault()
                choose(opt)
              }}
              onMouseEnter={() => setActive(i)}
              className={`block w-full px-3 py-2 text-left ${
                i === active ? 'bg-orange-50' : ''
              } ${opt.typed ? 'border-b border-dashed border-gray-200' : ''}`}
            >
              <div className={`text-sm ${opt.typed ? 'font-semibold text-brand-600' : 'text-gray-900'}`}>
                {opt.typed ? `Use “${opt.title}” as typed` : opt.title}
              </div>
              {opt.detail && <div className="text-xs text-gray-500 truncate">{opt.detail}</div>}
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        onClick={useCurrentLocation}
        disabled={disabled}
        className="mt-1 text-xs font-medium text-brand-600 hover:text-brand-700 disabled:text-gray-400"
      >
        Use my current location
      </button>
      {gpsState && <div className="text-xs text-gray-500 mt-0.5">{gpsState}</div>}
    </div>
  )
}
