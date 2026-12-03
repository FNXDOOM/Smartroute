import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildAmbientAnimations,
  createStreetLoop,
  resolveApproachOrigin,
  tierVehicleKind,
} from './ambientFleet.js'
import { haversine } from './routeUtils.js'

test('tierVehicleKind maps ride tiers to vehicle icons', () => {
  assert.equal(tierVehicleKind('swift-moto'), 'bike')
  assert.equal(tierVehicleKind('swift-xl'), 'van')
  assert.equal(tierVehicleKind('swift-x'), 'auto')
  assert.equal(tierVehicleKind('swift-lux'), 'car')
  assert.equal(tierVehicleKind(undefined), 'car')
})

test('createStreetLoop produces a closed multi-point loop near center', () => {
  const loop = createStreetLoop(12.9784, 77.6408, 2, 400)
  assert.ok(loop.length >= 6)
  assert.deepEqual(loop[0], loop.at(-1))
  const dist = haversine([77.6408, 12.9784], loop[0])
  assert.ok(dist > 50 && dist < 2000)
})

test('buildAmbientAnimations fills requested count and preserves real fleet vehicles', () => {
  const real = [
    { id: 7, license_plate: 'KA01AB1234', status: 'active', lat: 12.9784, lng: 77.6408 },
    { id: 8, license_plate: 'KA01AB9999', status: 'offline', lat: 12.97, lng: 77.64 },
  ]
  const specs = buildAmbientAnimations({
    center: [12.9784, 77.6408],
    count: 5,
    preferredKind: 'bike',
    vehicles: real,
  })
  assert.equal(specs.length, 5)
  assert.equal(specs[0].vehicleId, 7)
  assert.equal(specs[1].vehicle.vehicle_type, 'bike')
  assert.ok(specs.every(item => item.loop && item.path.length >= 6 && item.durationMs >= 20_000))
})

test('resolveApproachOrigin offsets when vehicle is missing or right on pickup', () => {
  const pickup = { lat: 12.9784, lng: 77.6408 }
  const fromSame = resolveApproachOrigin({ lat: 12.9784, lng: 77.6408 }, pickup)
  assert.ok(haversine([fromSame.lng, fromSame.lat], [pickup.lng, pickup.lat]) > 400)

  const far = resolveApproachOrigin({ lat: 12.971, lng: 77.631 }, pickup)
  assert.deepEqual(far, { lat: 12.971, lng: 77.631 })
})
