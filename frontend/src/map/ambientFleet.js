// Shared Uber-like ambient fleet and approach-route helpers.
// All coordinates passed to AppMap / buildRoute use [lng, lat].
import { haversine } from './routeUtils.js'

const AMBIENT_KINDS = ['car', 'auto', 'bike', 'car', 'van', 'auto', 'bike', 'car']

export function tierVehicleKind(rideOptionId) {
  if (rideOptionId === 'swift-moto') return 'bike'
  if (rideOptionId === 'swift-xl') return 'van'
  if (rideOptionId === 'swift-x') return 'auto'
  return 'car'
}

function offsetLngLat([lng, lat], eastMeters, northMeters) {
  const latScale = 111_195
  const lngScale = Math.max(1e-5, 111_195 * Math.cos((lat * Math.PI) / 180))
  return [lng + eastMeters / lngScale, lat + northMeters / latScale]
}

/**
 * Generate a closed multi-corner city-block loop around [lat, lng] so
 * vehicles cruise smoothly along realistic street headings and turns.
 */
export function createStreetLoop(centerLat, centerLng, index = 0, radiusMeters = 450) {
  const angle = (index * 2.399963) % (Math.PI * 2) // golden-angle spread
  const ringDistance = 180 + (index % 4) * 210
  const anchor = offsetLngLat(
    [centerLng, centerLat],
    Math.cos(angle) * ringDistance,
    Math.sin(angle) * ringDistance,
  )
  const w = radiusMeters * (0.7 + (index % 3) * 0.25)
  const h = radiusMeters * (0.65 + ((index + 1) % 3) * 0.25)
  const dir = index % 2 === 0 ? 1 : -1

  // Octagonal / block-style loop with smooth corner segments.
  const corners = [
    [-w * 0.5, -h * 0.5],
    [w * 0.35, -h * 0.5],
    [w * 0.5, -h * 0.2],
    [w * 0.5, h * 0.45],
    [w * 0.15, h * 0.5],
    [-w * 0.4, h * 0.5],
    [-w * 0.5, h * 0.15],
    [-w * 0.5, -h * 0.5],
  ]
  const ordered = dir > 0 ? corners : [...corners].reverse()
  return ordered.map(([dx, dy]) => offsetLngLat(anchor, dx, dy))
}

/**
 * Compute an approach starting point if the vehicle's stored coordinate is
 * missing or already right on top of the pickup pin (< 40m).
 */
export function resolveApproachOrigin(vehicle, pickup, fallbackMeters = 750) {
  if (!pickup || !Number.isFinite(pickup.lat) || !Number.isFinite(pickup.lng)) return null
  if (Number.isFinite(vehicle?.lat) && Number.isFinite(vehicle?.lng)) {
    const dist = haversine([vehicle.lng, vehicle.lat], [pickup.lng, pickup.lat])
    if (dist >= 40) return { lat: vehicle.lat, lng: vehicle.lng }
  }
  const [lng, lat] = offsetLngLat([pickup.lng, pickup.lat], fallbackMeters * 0.72, fallbackMeters * 0.68)
  return { lat, lng }
}

/**
 * Build animation specs for AppMap / RasterRideMap `vehicleAnimations`.
 * When `vehicles` are provided, each non-offline vehicle gets a smooth patrol
 * loop centered at its own coordinates; otherwise (or if `fillToCount` is set)
 * ambient Uber-like vehicles are generated around `center`.
 */
export function buildAmbientAnimations({
  center = [12.9784, 77.6408],
  count = 6,
  preferredKind = null,
  vehicles = [],
  fillToCount = true,
  keyPrefix = 'ambient',
} = {}) {
  const [centerLat, centerLng] = Array.isArray(center) && center.length >= 2
    && Number.isFinite(center[0]) && Number.isFinite(center[1])
    ? center
    : [12.9784, 77.6408]

  const specs = []
  const activeReal = (Array.isArray(vehicles) ? vehicles : []).filter(
    v => v && v.status !== 'offline' && Number.isFinite(v.lat) && Number.isFinite(v.lng),
  )

  activeReal.forEach((vehicle, index) => {
    const path = createStreetLoop(vehicle.lat, vehicle.lng, index, 320)
    const durationMs = 28_000 + (index % 4) * 5_500
    specs.push({
      key: `${keyPrefix}-real-${vehicle.id}-${vehicle.lat.toFixed(4)}-${vehicle.lng.toFixed(4)}`,
      vehicleId: vehicle.id,
      vehicle,
      path,
      durationMs,
      startProgress: (index * 0.19) % 1,
      loop: true,
      drawTrail: false,
    })
  })

  if (fillToCount || activeReal.length === 0) {
    const needed = Math.max(0, count - specs.length)
    const gridKey = `${centerLat.toFixed(2)},${centerLng.toFixed(2)}`
    for (let i = 0; i < needed; i += 1) {
      const idx = specs.length + i
      const kind = preferredKind && i < 2 ? preferredKind : AMBIENT_KINDS[idx % AMBIENT_KINDS.length]
      const path = createStreetLoop(centerLat, centerLng, idx, 380 + (i % 3) * 90)
      const id = `ambient-${idx + 1}`
      const durationMs = kind === 'bike' ? 24_000 + (i % 3) * 3_500 : 30_000 + (i % 4) * 5_000
      specs.push({
        key: `${keyPrefix}-${gridKey}-${id}-${kind}`,
        vehicleId: id,
        vehicle: {
          id,
          license_plate: `KA-01-SR-${110 + idx}`,
          status: 'active',
          vehicle_type: kind,
          lat: path[0][1],
          lng: path[0][0],
        },
        path,
        durationMs,
        startProgress: (idx * 0.23) % 1,
        loop: true,
        drawTrail: false,
      })
    }
  }

  return specs
}

/**
 * Normalize single `vehicleAnimation`, array `vehicleAnimations`, and `ambientFleet`
 * into one deduplicated animation list for AppMap and RasterRideMap.
 */
export function resolveAnimations({
  vehicleAnimation = null,
  vehicleAnimations = [],
  ambientFleet = null,
  center = [12.9784, 77.6408],
} = {}) {
  const list = []
  const seenIds = new Set()

  const pushSpec = (spec) => {
    if (!spec || spec.vehicleId == null || !Array.isArray(spec.path) || spec.path.length < 2) return
    const key = String(spec.vehicleId)
    if (seenIds.has(key)) return
    seenIds.add(key)
    list.push(spec)
  }

  if (vehicleAnimation) pushSpec(vehicleAnimation)
  if (Array.isArray(vehicleAnimations)) {
    for (const item of vehicleAnimations) pushSpec(item)
  }

  if (ambientFleet) {
    const cfg = ambientFleet === true ? {} : ambientFleet
    if (cfg.enabled !== false) {
      const ambient = buildAmbientAnimations({
        center: cfg.center || center,
        count: cfg.count ?? 6,
        preferredKind: cfg.preferredKind ?? null,
        vehicles: cfg.vehicles ?? [],
        fillToCount: cfg.fillToCount ?? true,
        keyPrefix: cfg.keyPrefix || 'ambient',
      })
      for (const item of ambient) pushSpec(item)
    }
  }

  return list
}
