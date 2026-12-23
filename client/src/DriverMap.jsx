import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import { normRoute, validCoord } from './tracking'

// In-app live map. OneMap (Singapore Land Authority) basemap first, with
// OneMap attribution + link; if OneMap tiles fail repeatedly the layer
// swaps to OpenStreetMap so the map never sits blank. No API key/secret
// in the client — tiles are public, routing/ETA come from our server.
//
// points: [{lat,lng,label,kind:'pickup'|'stop'|'dropoff'|'job'}]
// driverPos: {lat,lng}|null, driverStale/driverUpdatedLabel for freshness.
// route: server route {geometry,distanceKm,etaMinutes,source} | null —
// road geometry when OneMap answered, dashed estimate line otherwise.
// nextTarget: fallback dashed line target when no route geometry.
//
// No-jump rule: fit bounds only when the stop set changes (by value);
// driver polls move the marker and pan only if it leaves the viewport.

const ONEMAP_TILES = 'https://www.onemap.gov.sg/maps/tiles/Original/{z}/{x}/{y}.png'
const ONEMAP_ATTRIBUTION =
  '<a href="https://www.onemap.gov.sg/" target="_blank" rel="noreferrer">OneMap</a> &copy; Singapore Land Authority'
const OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'

const KIND = {
  pickup: { color: '#16a34a', letter: 'P' },
  stop: { color: '#f97316', letter: 'S' },
  dropoff: { color: '#dc2626', letter: 'D' },
  job: { color: '#d97706', letter: '•' },
}

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]))
}

function pinIcon(point, index) {
  const k = KIND[point.kind] || KIND.stop
  const label = point.pinLabel || (point.kind === 'stop' || point.kind === 'job' ? String(index + 1) : k.letter)
  return L.divIcon({
    className: '',
    html: `<div style="min-width:28px;height:28px;padding:0 4px;border-radius:999px;background:${k.color};color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:13px;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)">${esc(label)}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  })
}

function driverIcon(stale) {
  const bg = stale ? '#6b7280' : '#2563eb'
  return L.divIcon({
    className: '',
    html: `<div style="width:34px;height:34px;border-radius:50%;background:${bg};color:#fff;display:flex;align-items:center;justify-content:center;font-size:18px;border:3px solid #fff;box-shadow:0 0 0 5px ${bg}44,0 1px 5px rgba(0,0,0,.45);${stale ? 'opacity:.75' : ''}">🚚</div>`,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
  })
}

export default function RouteMap({
  points = [],
  driverPos = null,
  driverStale = false,
  driverUpdatedLabel = null,
  driverLabel = 'Driver',
  nextTarget = null,
  route = null,
  height = 220,
}) {
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const layerRef = useRef(null)
  const fittedKeyRef = useRef(null)
  const boundsRef = useRef([])
  const [tileSource, setTileSource] = useState('onemap')

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = L.map(containerRef.current, { zoomControl: true, attributionControl: true })
    let errors = 0
    let fellBack = false
    const oneMap = L.tileLayer(ONEMAP_TILES, { maxZoom: 19, attribution: ONEMAP_ATTRIBUTION })
    oneMap.on('tileerror', () => {
      errors += 1
      if (!fellBack && errors >= 4) {
        fellBack = true
        map.removeLayer(oneMap)
        L.tileLayer(OSM_TILES, { maxZoom: 19, attribution: OSM_ATTRIBUTION }).addTo(map)
        setTileSource('osm')
      }
    })
    oneMap.addTo(map)
    map.setView([1.3521, 103.8198], 11)
    mapRef.current = map
    layerRef.current = L.layerGroup().addTo(map)
    const t = setTimeout(() => map.invalidateSize(), 150)
    return () => {
      clearTimeout(t)
      map.remove()
      mapRef.current = null
      layerRef.current = null
      fittedKeyRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    const valid = (points || []).filter(validCoord)
    const driver = validCoord(driverPos) ? { lat: Number(driverPos.lat), lng: Number(driverPos.lng) } : null
    const target = validCoord(nextTarget) ? { lat: Number(nextTarget.lat), lng: Number(nextTarget.lng) } : null
    const norm = normRoute(route)
    const routeLatLngs = norm ? norm.geometry.map((p) => [p.lat, p.lng]) : []

    // Faint order line pickup -> stops -> drop-off under everything.
    if (valid.length > 1) {
      L.polyline(valid.map((p) => [Number(p.lat), Number(p.lng)]), {
        color: '#f97316', weight: 3, opacity: 0.45,
      }).addTo(layer)
    }
    // Road route (solid) or estimate (dashed) from the server.
    if (routeLatLngs.length > 1) {
      L.polyline(routeLatLngs, {
        color: '#2563eb', weight: 5, opacity: 0.9,
        dashArray: norm.source === 'estimate' ? '7 7' : null,
      }).addTo(layer)
    } else if (driver && target) {
      L.polyline([[driver.lat, driver.lng], [target.lat, target.lng]], {
        color: '#2563eb', weight: 3, opacity: 0.8, dashArray: '6 6',
      }).addTo(layer)
    }

    valid.forEach((p, i) => {
      L.marker([Number(p.lat), Number(p.lng)], { icon: pinIcon(p, i) })
        .bindPopup(esc(p.label || `Stop ${i + 1}`))
        .addTo(layer)
    })
    if (driver) {
      L.marker([driver.lat, driver.lng], { icon: driverIcon(driverStale), zIndexOffset: 1000 })
        .bindPopup(esc(
          driverStale && driverUpdatedLabel
            ? `${driverLabel} — last seen ${driverUpdatedLabel}`
            : driverLabel,
        ))
        .addTo(layer)
    }

    const bounds = [
      ...valid.map((p) => [Number(p.lat), Number(p.lng)]),
      ...(driver ? [[driver.lat, driver.lng]] : []),
      ...routeLatLngs,
    ]
    boundsRef.current = bounds
    const pointsKey = JSON.stringify(valid.map((p) => [p.lat, p.lng, p.kind || '']))
    if (pointsKey !== fittedKeyRef.current) {
      fittedKeyRef.current = pointsKey
      if (bounds.length === 1) map.setView(bounds[0], 15)
      else if (bounds.length > 1) map.fitBounds(L.latLngBounds(bounds), { padding: [28, 28] })
      else map.setView([1.3521, 103.8198], 11)
      return
    }
    if (driver && !map.getBounds().contains([driver.lat, driver.lng])) {
      map.panTo([driver.lat, driver.lng], { animate: true })
    }
  }, [points, driverPos, driverStale, driverUpdatedLabel, driverLabel, nextTarget, route])

  const recenter = () => {
    const map = mapRef.current
    const bounds = boundsRef.current
    if (!map || !bounds.length) return
    if (bounds.length === 1) map.setView(bounds[0], 15)
    else map.fitBounds(L.latLngBounds(bounds), { padding: [28, 28] })
  }

  return (
    <div className="relative" style={{ height, width: '100%' }}>
      <div
        ref={containerRef}
        style={{ height: '100%', width: '100%', borderRadius: 12, overflow: 'hidden' }}
        className="border border-gray-200 bg-gray-100"
      />
      <div className="absolute left-2 top-2 z-[500] flex gap-1 text-[10px] font-bold">
        <span className="rounded-full bg-white/90 px-2 py-0.5 text-green-700 shadow">P Pickup</span>
        <span className="rounded-full bg-white/90 px-2 py-0.5 text-red-700 shadow">D Drop-off</span>
        <span className="rounded-full bg-white/90 px-2 py-0.5 text-blue-700 shadow">🚚 Driver</span>
      </div>
      <button
        type="button"
        onClick={recenter}
        className="absolute right-2 top-2 z-[500] rounded-full bg-white/95 px-2.5 py-1 text-[11px] font-bold text-gray-800 shadow"
      >
        ◎ Recenter
      </button>
      {tileSource === 'onemap' && (
        <a
          href="https://www.onemap.gov.sg/"
          target="_blank"
          rel="noreferrer"
          className="absolute bottom-2 left-2 z-[500] rounded bg-white/90 px-1.5 py-0.5 text-[11px] font-extrabold text-emerald-800 shadow"
        >
          OneMap
        </a>
      )}
    </div>
  )
}
