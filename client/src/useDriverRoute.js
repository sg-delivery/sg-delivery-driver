import { useEffect, useRef, useState } from 'react'
import { getDriverRoute, getToken } from './api'
import { validCoord } from './tracking'

// Fetch road route/ETA for the points on screen. Keyed by coordinates
// rounded to ~100 m so GPS jitter does not spam the server; the server
// caches OneMap routes for 45 s on top of this. Keeps the last route
// while a refresh is in flight; failure leaves the dashed fallback line.
export function useDriverRoute(points) {
  const [route, setRoute] = useState(null)
  const valid = (points || []).filter(validCoord)
  const key = valid.map((p) => `${Number(p.lat).toFixed(3)},${Number(p.lng).toFixed(3)}`).join('|')
  const keyRef = useRef('')
  useEffect(() => {
    if (valid.length < 2 || key === keyRef.current) return undefined
    keyRef.current = key
    let cancelled = false
    const t = setTimeout(() => {
      getDriverRoute(getToken(), valid.map((p) => ({ lat: Number(p.lat), lng: Number(p.lng) })))
        .then((d) => { if (!cancelled && d.route) setRoute(d.route) })
        .catch(() => {})
    }, 600)
    return () => { cancelled = true; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return valid.length >= 2 ? route : null
}
