import { buildRoute, lerpAngle } from './routeUtils.js'

export const SPEEDS = { bike: 8, auto: 7, car: 10, suv: 10 }
export const STOP_SECONDS = 1.5
const RAMP_METRES = 20
const SNAP_METRES = 65
const MAX_SPEED_MPS = 45
const JITTER_METRES = 2
const SPEED_RESPONSE_SECONDS = 0.35
const STALE_MS = 20_000
const TURN_RATE = -60 * Math.log(0.85)
const timestampValue = value => Number.isFinite(value) ? value
  : typeof value === 'string' ? Number.isFinite(Number(value)) ? Number(value) : Date.parse(value) : null

export default class VehicleAnimator {
  constructor({ type = 'car', coords = [], pickupDistance, live = false, onUpdate, onArrivePickup, onArriveDrop, sharedClock = false } = {}) {
    Object.assign(this, { live, onUpdate, onArrivePickup, onArriveDrop, sharedClock })
    this.speed = SPEEDS[type] ?? SPEEDS.car
    this.setRoute(coords, pickupDistance)
  }

  setRoute(coords, pickupDistance, { preservePosition } = {}) {
    let routeCoords = coords
    let pickupOffset = 0
    if (this.live && preservePosition?.every(Number.isFinite) && coords.length > 1) {
      const original = buildRoute(coords)
      const projection = original.project(preservePosition)
      const sample = original.pointAtDistance(projection.distance)
      const connector = buildRoute([preservePosition, sample.position]).length
      routeCoords = [preservePosition, sample.position, ...original.coords.slice(sample.segmentIndex + 1)]
      pickupOffset = pickupDistance == null ? 0 : connector - projection.distance
    }
    this.route = buildRoute(routeCoords)
    this.pickup = pickupDistance == null ? null : Math.min(this.route.length, Math.max(0, pickupDistance + pickupOffset))
    this.distance = 0
    this.heading = this.route.pointAtDistance(0).bearing
    this.lastFix = null
    this.liveGoal = 0
    this.liveVelocity = 0
    this.liveSpeed = this.speed
    this.wait = 0
    this.status = 'IDLE'
    const sample = this.route.pointAtDistance(0)
    this.sample = { ...sample, distanceTravelled: 0 }
  }

  setSpeed(mps) { if (Number.isFinite(mps) && mps > 0) this.speed = mps }

  start() {
    if (this.destroyed) return
    if (this.status === 'IDLE') this.status = this.pickup == null ? 'TO_DROP' : 'TO_PICKUP'
    this.resume()
  }

  resume() {
    if (this.running || this.destroyed) return
    this.running = true
    if (this.sharedClock) return
    let last
    const frame = (now) => {
      if (!this.running) return
      if (!document.hidden && last != null) this.tick(Math.min((now - last) / 1000, 0.1))
      last = document.hidden ? undefined : now
      if (this.running) this.frame = requestAnimationFrame(frame)
    }
    this.frame = requestAnimationFrame(frame)
  }

  pause() {
    this.running = false
    if (this.frame != null) cancelAnimationFrame(this.frame)
    this.frame = null
  }

  destroy() { this.pause(); this.destroyed = true }

  setLiveStatus(status) {
    if (!this.live || status === this.status) return
    const previous = this.status
    this.status = status
    if (status === 'WAITING_PICKUP' || (previous === 'TO_PICKUP' && status === 'TO_DROP')) this.onArrivePickup?.()
    if (status === 'WAITING_DROP' || (previous === 'TO_DROP' && status === 'COMPLETED')) this.onArriveDrop?.()
  }

  animateTo(position, timestamp) {
    if (!this.live || this.destroyed || !this.route.coords.length
      || !Array.isArray(position) || !position.every(Number.isFinite)) return false
    const now = performance.now()
    const observedAt = timestampValue(timestamp)
    const previous = this.lastFix
    if (previous && Number.isFinite(observedAt) && Number.isFinite(previous.timestamp)
      && observedAt <= previous.timestamp) return false

    const receivedSeconds = previous ? Math.max(0, (now - previous.receivedAt) / 1000) : 0
    const observedSeconds = previous && Number.isFinite(observedAt) && Number.isFinite(previous.timestamp)
      ? (observedAt - previous.timestamp) / 1000 : receivedSeconds
    const elapsed = Math.max(0.25, observedSeconds > 0 ? observedSeconds : receivedSeconds)
    const silence = previous ? now - previous.receivedAt : 0
    const priorDistance = previous?.distance ?? this.distance
    const stale = !!previous && (silence >= STALE_MS || elapsed >= STALE_MS / 1000)
    const maxForward = stale ? this.route.length : Math.min(this.route.length, priorDistance + elapsed * MAX_SPEED_MPS + 25)
    let fix = this.route.project(position, priorDistance)

    if (fix.offset > SNAP_METRES) return false
    if (previous && fix.distance > maxForward) {
      const ahead = this.route.project(position, priorDistance, priorDistance, maxForward)
      if (ahead.offset > SNAP_METRES) return false
      fix = ahead
    }
    // A short backward correction is useful while the displayed marker is
    // intentionally behind delayed GPS; larger backtracking is rejected.
    if (previous && fix.distance < this.distance - 2 && !stale) return false

    const progress = Math.max(this.distance, fix.distance)
    const moved = previous ? fix.distance - previous.distance : progress - this.distance
    this.lastFix = {
      distance: fix.distance,
      position,
      receivedAt: now,
      timestamp: Number.isFinite(observedAt) ? observedAt : previous?.timestamp ?? null,
    }

    this.liveGoal = progress
    if (previous && Math.abs(moved) < JITTER_METRES) {
      // Ignore metre-scale GPS wander without restarting a pending glide.
      this.liveSpeed = this.liveGoal - this.distance > JITTER_METRES ? this.liveSpeed : 0
    } else {
      const inferred = previous ? Math.max(0, moved) / elapsed : this.speed
      this.liveSpeed = Math.min(MAX_SPEED_MPS, inferred || (progress > this.distance ? this.speed : 0))
    }
    return true
  }

  tick(dt) {
    if (!this.running || !this.route.coords.length) return
    if (this.live) {
      if (this.liveGoal > this.distance && dt > 0) {
        const decay = Math.exp(-dt / SPEED_RESPONSE_SECONDS)
        const previousVelocity = this.liveVelocity
        this.liveVelocity = this.liveSpeed + (previousVelocity - this.liveSpeed) * decay
        const remaining = this.liveGoal - this.distance
        const step = this.liveSpeed * dt
          + (previousVelocity - this.liveSpeed) * SPEED_RESPONSE_SECONDS * (1 - decay)
        if (step >= remaining) {
          this.distance = this.liveGoal
          this.liveVelocity = 0
        } else {
          this.distance += step
        }
      } else if (this.liveGoal <= this.distance) {
        this.liveVelocity = 0
      }
    } else if (this.wait > 0) {
      this.wait = Math.max(0, this.wait - dt)
      if (!this.wait) this.status = this.status === 'WAITING_PICKUP' ? 'TO_DROP' : 'COMPLETED'
    } else if (this.status === 'TO_PICKUP' || this.status === 'TO_DROP') {
      const pickup = this.status === 'TO_PICKUP'
      const end = pickup ? this.pickup : this.route.length
      const start = pickup ? 0 : this.pickup ?? 0
      const ramp = Math.min(RAMP_METRES, (end - start) / 2) || 1
      const factor = 0.25 + 0.75 * Math.min(1, Math.max(0, Math.min(this.distance - start, end - this.distance) / ramp))
      this.distance = Math.min(end, this.distance + this.speed * factor * dt)
      if (this.distance >= end) {
        this.wait = STOP_SECONDS
        this.status = pickup ? 'WAITING_PICKUP' : 'WAITING_DROP'
        if (pickup) this.onArrivePickup?.()
        else this.onArriveDrop?.()
      }
    }
    const sample = this.route.pointAtDistance(this.distance)
    this.heading = lerpAngle(this.heading, sample.bearing, 1 - Math.exp(-TURN_RATE * dt))
    this.sample = { ...sample, bearing: this.heading, distanceTravelled: this.distance }
    const route = this.route
    this.onUpdate?.({ ...this.sample, get remainingCoords() { return [sample.position, ...route.coords.slice(sample.segmentIndex + 1)] } })
  }
}
