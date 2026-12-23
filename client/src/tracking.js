// Shared live-tracking helpers (customer + driver copies kept in sync).
export function validCoord(p) {
  if (!p) return false
  const lat = Number(p.lat)
  const lng = Number(p.lng)
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= 1.15 && lat <= 1.55 && lng >= 103.55 && lng <= 104.15
}

export function normRoute(route) {
  if (!route || typeof route !== 'object') return null
  const geometry = (Array.isArray(route.geometry) ? route.geometry : [])
    .map((p) => Array.isArray(p) ? { lat: Number(p[0]), lng: Number(p[1]) } : { lat: Number(p?.lat), lng: Number(p?.lng) })
    .filter(validCoord)
  const distanceKm = Number(route.distanceKm)
  const etaMinutes = Number(route.etaMinutes)
  if (geometry.length < 2 && !Number.isFinite(distanceKm)) return null
  return {
    geometry,
    distanceKm: Number.isFinite(distanceKm) ? distanceKm : null,
    etaMinutes: Number.isFinite(etaMinutes) ? Math.max(1, Math.round(etaMinutes)) : null,
    source: route.source === 'onemap' ? 'onemap' : 'estimate',
    targetKind: route.targetKind || null,
    legs: Array.isArray(route.legs) ? route.legs : [],
  }
}

export function etaLine(route, targetKind) {
  const r = normRoute(route)
  if (!r || r.etaMinutes === null) return null
  const where = targetKind === 'pickup' ? 'to pickup' : targetKind === 'dropoff' ? 'to drop-off' : ''
  const dist = r.distanceKm !== null ? ` · ${r.distanceKm.toFixed(1)} km` : ''
  const approx = r.source === 'estimate' ? ' (estimate)' : ''
  return `About ${r.etaMinutes} min ${where}${dist}${approx}`.replace(/\s+/g, ' ').trim()
}

export function orderPoints(order, { remainingOnly = false } = {}) {
  if (!order) return []
  const points = []
  if (!remainingOnly || order.status !== 'picked_up') {
    points.push({ lat: order.pickupLat, lng: order.pickupLng, label: `Pickup — ${order.pickupAddress || ''}`, kind: 'pickup' })
  }
  ;(order.stops || []).forEach((s, i) => {
    points.push({
      lat: s?.lat ?? s?.latitude,
      lng: s?.lng ?? s?.longitude,
      label: `Stop ${i + 1} — ${s?.address || ''}`,
      kind: 'stop',
    })
  })
  points.push({ lat: order.dropoffLat, lng: order.dropoffLng, label: `Drop-off — ${order.dropoffAddress || ''}`, kind: 'dropoff' })
  return points.filter(validCoord).map((p) => ({ ...p, lat: Number(p.lat), lng: Number(p.lng) }))
}

export function nextTargetFor(order) {
  if (!order) return null
  if (order.status === 'picked_up') {
    const p = { lat: order.dropoffLat, lng: order.dropoffLng, kind: 'dropoff', label: order.dropoffAddress }
    return validCoord(p) ? { ...p, lat: Number(p.lat), lng: Number(p.lng) } : null
  }
  if (['accepted', 'arrived', 'at_pickup'].includes(order.status)) {
    const p = { lat: order.pickupLat, lng: order.pickupLng, kind: 'pickup', label: order.pickupAddress }
    return validCoord(p) ? { ...p, lat: Number(p.lat), lng: Number(p.lng) } : null
  }
  return null
}
