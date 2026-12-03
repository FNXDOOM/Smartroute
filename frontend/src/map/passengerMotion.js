import { buildRoute, haversine, lerpAngle } from './routeUtils.js'

export const STALE_MS = 20_000

const MAX_SPEED_MPS = 45
const JUMP_ALLOWANCE_METRES = 25
const SNAP_METRES = 65
const JITTER_METRES = 2
const SPEED_RESPONSE_SECONDS = 0.35
const TRAIL_UPDATE_INTERVAL_MS = 100

const validPoint = point => Array.isArray(point)
  && point.length >= 2 && Number.isFinite(point[0]) && Number.isFinite(point[1])
const timestampValue = value => Number.isFinite(value) ? value
  : typeof value === 'string' ? Number.isFinite(Number(value)) ? Number(value) : Date.parse(value) : null

function sameGeometry(a, b) {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (!validPoint(a[i]) || !validPoint(b[i]) || a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false
  }
  return true
}

function fixInterval(previous, timestamp, now) {
  const timestampDelta = Number.isFinite(timestamp) && Number.isFinite(previous?.timestamp)
    ? (timestamp - previous.timestamp) / 1000 : NaN
  const receivedDelta = previous ? (now - previous.now) / 1000 : NaN
  return Math.max(0.25, timestampDelta > 0 ? timestampDelta : receivedDelta > 0 ? receivedDelta : 0.25)
}

export function acceptFix(previous, point, now, timestamp) {
  timestamp = timestampValue(timestamp)
  if (!validPoint(point)) return null
  if (previous && Number.isFinite(timestamp) && Number.isFinite(previous.timestamp)
    && timestamp <= previous.timestamp) return null

  const silence = previous ? Math.max(0, now - previous.now) : 0
  const interval = fixInterval(previous, timestamp, now)
  if (previous && silence < STALE_MS) {
    const plausibleDistance = Math.max(JUMP_ALLOWANCE_METRES, interval * MAX_SPEED_MPS + JUMP_ALLOWANCE_METRES)
    if (haversine(previous.point, point) > plausibleDistance) return null
  }

  return {
    point,
    now,
    timestamp: Number.isFinite(timestamp) ? timestamp : previous?.timestamp ?? null,
    reacquired: !!previous && silence >= STALE_MS,
  }
}

export function routeProgress(route, point, previous = null, maxForward = 200) {
  if (!route?.coords?.length || !validPoint(point)) return null
  const fix = route.project(point, previous ?? 0)
  if (fix.offset > SNAP_METRES) return null

  if (previous != null) {
    const ceiling = Math.min(route.length, previous + Math.max(0, maxForward))
    if (fix.distance < previous || fix.distance > ceiling) {
      const ahead = route.project(point, previous, previous, ceiling)
      // At overlapping roads, prefer the nearly identical projection in the forward window.
      if (ahead.offset <= Math.min(SNAP_METRES, fix.offset + 3)) return ahead.distance
      if (fix.distance < previous - 8 || fix.distance > ceiling) return null
    }
  }
  return Math.max(previous ?? 0, fix.distance)
}

export function smoothHeading(from, to, dt) {
  return lerpAngle(from, to, 1 - 0.85 ** (Math.max(0, dt) * 60))
}

export function trailFeatures(route, distance, color) {
  if (!route?.coords || route.coords.length < 2) return { type: 'FeatureCollection', features: [] }
  const { position, segmentIndex } = route.pointAtDistance(distance)
  const line = (coordinates, tint) => ({
    type: 'Feature', properties: { tint }, geometry: { type: 'LineString', coordinates },
  })
  return {
    type: 'FeatureCollection',
    features: [
      ...(distance > 0 ? [line([...route.coords.slice(0, segmentIndex + 1), position], '#a1a1aa')] : []),
      ...(distance < route.length ? [line([position, ...route.coords.slice(segmentIndex + 1)], color)] : []),
    ],
  }
}

export function lineFeatureData(coords) {
  return {
    type: 'FeatureCollection',
    features: coords.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }] : [],
  }
}

function routeTail(route, distance) {
  const sample = route.pointAtDistance(distance)
  return { sample, coords: [sample.position, ...route.coords.slice(sample.segmentIndex + 1)] }
}

function makeRouteFromPosition(route, position, startDistance) {
  const tail = routeTail(route, startDistance)
  const connector = haversine(position, tail.sample.position)
  return {
    route: buildRoute([position, ...tail.coords]),
    offset: connector - startDistance,
  }
}

function pointAt(route, distance) {
  return route?.coords?.length ? route.pointAtDistance(distance) : null
}

function drawTrail(map, state, force = false, now = performance.now()) {
  const source = map.getSource('route')
  if (!source) return

  const sample = pointAt(state.motionRoute, state.distance)
  const segment = sample?.segmentIndex ?? -1
  if (!force && source === state.lastTrailSource && segment === state.lastTrailSegment
    && (state.distance === state.lastTrailDistance || now - state.lastTrailAt < TRAIL_UPDATE_INTERVAL_MS)) return

  const data = state.mode === 'road' && state.route?.coords?.length > 1
    ? trailFeatures(state.route, state.distance, state.color)
    : lineFeatureData(state.inputCoords || [])
  source.setData(data)
  state.lastTrailSource = source
  state.lastTrailAt = now
  state.lastTrailDistance = state.distance
  state.lastTrailSegment = segment
}

function hasMotion(state) {
  const remaining = Math.max(0, state.goal - state.distance)
  return remaining > 0.05 && (state.speedTarget > 0.05 || state.velocity > 0.05)
}

function scheduleFrame(map, marker, id, frames) {
  if (frames.has(id)) return
  frames.set(id, requestAnimationFrame((time) => {
    frames.delete(id)
    const state = marker.trackingMotion
    if (!state) return

    if (document.hidden) {
      state.lastFrame = null
      if (hasMotion(state)) scheduleFrame(map, marker, id, frames)
      return
    }

    const dt = state.lastFrame == null ? 0 : Math.min(0.1, Math.max(0, (time - state.lastFrame) / 1000))
    state.lastFrame = time
    if (dt > 0) {
      const decay = Math.exp(-dt / SPEED_RESPONSE_SECONDS)
      const previousVelocity = state.velocity
      state.velocity = state.speedTarget + (previousVelocity - state.speedTarget) * decay
      const remaining = Math.max(0, state.goal - state.distance)
      const step = state.speedTarget * dt
        + (previousVelocity - state.speedTarget) * SPEED_RESPONSE_SECONDS * (1 - decay)
      if (step >= remaining) {
        state.distance = state.goal
        state.velocity = 0
      } else {
        state.distance += step
      }
    }

    const sample = pointAt(state.motionRoute, state.distance)
    const moving = hasMotion(state)
    if (sample) {
      marker.setLngLat(sample.position)
      if (dt > 0) marker.setRotation(smoothHeading(marker.getRotation(), sample.bearing, dt))
      state.sample = { ...sample, distanceTravelled: state.distance }
      if (state.drawTrail && state.mode === 'road') {
        drawTrail(map, state, !moving || sample.segmentIndex !== state.lastTrailSegment, time)
      } else if (state.drawTrail && !moving) {
        drawTrail(map, state, true, time)
      }
      if (map.__followCamera && !map.__followPaused) map.jumpTo({ center: sample.position })
    }

    if (moving) {
      scheduleFrame(map, marker, id, frames)
    } else {
      state.velocity = 0
      state.speedTarget = 0
      if (sample) {
        state.distance = Math.min(state.distance, state.goal)
        state.sample = { ...sample, distanceTravelled: state.distance }
      }
      state.lastFrame = null
    }
  }))
}

function setMotionRoute(state, route, currentPosition, startDistance) {
  const composed = makeRouteFromPosition(route, currentPosition, startDistance)
  state.route = composed.route
  state.motionRoute = composed.route
  state.routeOffset = composed.offset
  state.distance = 0
  state.goal = 0
  state.mode = 'road'
}

export function animatePassengerFix(map, marker, vehicle, target, id, frames) {
  if (!validPoint(target)) return
  const coords = Array.isArray(map.__trackingRoute) ? map.__trackingRoute : []
  const snapped = !!vehicle.trackingSnap && coords.length > 1
  const now = performance.now()
  let state = marker.trackingMotion

  if (!state) {
    state = {
      inputCoords: coords,
      trackingKey: vehicle.trackingKey,
      snapped,
      drawTrail: vehicle.trackingDrawTrail !== false,
      baseRoute: snapped ? buildRoute(coords) : buildRoute([]),
      route: snapped ? buildRoute(coords) : buildRoute([]),
      motionRoute: buildRoute([]),
      routeOffset: 0,
      baseGoal: null,
      distance: 0,
      goal: 0,
      velocity: 0,
      speedTarget: 0,
      fix: null,
      mode: 'direct',
      color: vehicle.trackingLeg === 'drop' ? '#18181b' : '#2563eb',
      lastFrame: null,
      lastTrailAt: -Infinity,
      lastTrailDistance: -Infinity,
      lastTrailSegment: -1,
    }
    marker.trackingMotion = state
  }

  const geometryChanged = state.snapped !== snapped || !sameGeometry(state.inputCoords, coords)
  const visiblePosition = marker.getLngLat().toArray()
  if (geometryChanged) {
    const baseRoute = snapped ? buildRoute(coords) : buildRoute([])
    state.inputCoords = coords
    state.trackingKey = vehicle.trackingKey
    state.snapped = snapped
    state.baseRoute = baseRoute
    state.color = vehicle.trackingLeg === 'drop' ? '#18181b' : '#2563eb'
    state.baseGoal = null
    state.velocity = 0
    state.speedTarget = 0
    state.drawTrail = vehicle.trackingDrawTrail !== false

    if (baseRoute.coords.length > 1) {
      const currentProjection = baseRoute.project(visiblePosition)
      const targetProjection = baseRoute.project(target)
      const startDistance = currentProjection.offset <= SNAP_METRES
        ? currentProjection.distance : targetProjection.offset <= SNAP_METRES ? targetProjection.distance : 0
      setMotionRoute(state, baseRoute, visiblePosition, startDistance)
      state.baseGoal = startDistance
    } else {
      state.route = baseRoute
      state.motionRoute = buildRoute([visiblePosition, target])
      state.routeOffset = 0
      state.distance = 0
      state.goal = 0
      state.mode = 'direct'
    }
  } else {
    // Polling and socket snapshots often allocate an equivalent route array.
    // Keep the latest input reference without treating it as a reroute.
    state.inputCoords = coords
    state.trackingKey = vehicle.trackingKey
    state.drawTrail = vehicle.trackingDrawTrail !== false
    state.color = vehicle.trackingLeg === 'drop' ? '#18181b' : '#2563eb'
  }

  const previousFix = state.fix
  let fix = acceptFix(previousFix, target, now, vehicle.fixTimestamp)
  if (!fix) {
    if (!geometryChanged || !previousFix) {
      if (state.drawTrail && state.lastTrailSource !== map.getSource('route')) drawTrail(map, state, true, now)
      return
    }
    // A route can arrive separately from telemetry. Use the last accepted fix
    // without letting an older packet replace it or refresh its age.
    fix = previousFix
    target = previousFix.point
  }

  const elapsed = fixInterval(previousFix, fix.timestamp, now)
  if (!geometryChanged && state.mode === 'direct' && previousFix
    && haversine(previousFix.point, target) < JITTER_METRES) {
    state.fix = { ...fix, point: previousFix.point }
    if (state.drawTrail && state.lastTrailSource !== map.getSource('route')) drawTrail(map, state, true, now)
    return
  }
  const previousBaseGoal = state.baseGoal
  let projected = snapped
    ? routeProgress(state.baseRoute, target, previousBaseGoal,
      fix.reacquired ? state.baseRoute.length : elapsed * MAX_SPEED_MPS + JUMP_ALLOWANCE_METRES)
    : null

  if (projected != null) {
    if (state.mode !== 'road' || geometryChanged) {
      const current = marker.getLngLat().toArray()
      let startDistance = state.baseGoal
      if (startDistance == null) {
        const currentProjection = state.baseRoute.project(current)
        startDistance = currentProjection.offset <= SNAP_METRES ? currentProjection.distance : projected
      }
      setMotionRoute(state, state.baseRoute, current, startDistance)
    }

    const displayGoal = Math.max(state.distance, projected + state.routeOffset)
    const moved = geometryChanged || previousBaseGoal == null
      ? displayGoal - state.distance : projected - previousBaseGoal
    state.fix = fix

    // Anchor the deadband to the last motion target so slow travel eventually
    // crosses it. Heartbeats must not stop an in-flight animation.
    if (!previousFix || geometryChanged || Math.abs(moved) >= JITTER_METRES) {
      state.baseGoal = Math.max(previousBaseGoal ?? 0, projected)
      state.goal = displayGoal
      const rawSpeed = previousFix ? Math.max(0, moved) / elapsed : Math.max(0, moved) / 1.5
      state.speedTarget = Math.min(MAX_SPEED_MPS, rawSpeed || (moved > JITTER_METRES ? 8 : 0))
    }
    state.mode = 'road'
  } else {
    const current = marker.getLngLat().toArray()
    const path = Array.isArray(vehicle.trackingPath) && vehicle.trackingPath.length > 1
      ? vehicle.trackingPath.filter(validPoint) : [current, target]
    if (!path.length || haversine(path.at(-1), target) > 0.1) path.push(target)
    if (haversine(path[0], current) > 0.1) path.unshift(current)
    const direct = buildRoute(path)
    const fixMovement = previousFix ? haversine(previousFix.point, target) : direct.length
    const moved = fixMovement < JITTER_METRES ? 0 : direct.length
    state.motionRoute = direct
    state.route = state.baseRoute
    state.distance = 0
    state.goal = direct.length
    state.routeOffset = 0
    state.baseGoal = null
    state.mode = 'direct'
    state.fix = fix
    if (previousFix && moved < JITTER_METRES) {
      state.goal = 0
      state.speedTarget = 0
    } else {
      state.speedTarget = Math.min(MAX_SPEED_MPS, moved / (previousFix ? elapsed : 1.5)) || 8
    }
  }

  const sample = pointAt(state.motionRoute, state.distance)
  if (sample) {
    state.sample = { ...sample, distanceTravelled: state.distance }
    if (state.drawTrail && state.mode === 'road') drawTrail(map, state, geometryChanged || state.lastTrailAt === -Infinity, now)
    else if (state.drawTrail && geometryChanged) drawTrail(map, state, true, now)
  }

  if (hasMotion(state) && globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    if (frames.has(id)) cancelAnimationFrame(frames.get(id))
    frames.delete(id)
    state.distance = state.goal
    state.velocity = 0
    state.speedTarget = 0
    state.lastFrame = null
    const final = state.motionRoute.pointAtDistance(state.distance)
    marker.setLngLat(final.position)
    marker.setRotation(final.bearing)
    if (state.drawTrail) drawTrail(map, state, true, now)
    if (map.__followCamera && !map.__followPaused) map.jumpTo({ center: final.position })
  } else if (hasMotion(state)) {
    if (state.lastFrame == null) state.lastFrame = now
    scheduleFrame(map, marker, id, frames)
  }
  else if (state.drawTrail && state.mode === 'direct' && state.lastTrailSource !== map.getSource('route')) {
    drawTrail(map, state, true, now)
  }
}
