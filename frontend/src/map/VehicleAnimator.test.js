import assert from 'node:assert/strict'
import { test } from 'node:test'
import VehicleAnimator from './VehicleAnimator.js'
import { buildRoute, haversine, lerpAngle, shortestAngleDelta } from './routeUtils.js'

const coords = [[77, 13], [77.001, 13], [77.001, 13.003]]

test('route removes duplicate points and uses the shorter turn across north', () => {
  const route = buildRoute([coords[0], ...coords])
  assert.equal(route.coords.length, 3)
  assert.deepEqual(route.pointAtDistance(route.length).position, coords[2])
  assert.equal(shortestAngleDelta(359, 1), 2)
  assert.equal(lerpAngle(359, 1, 0.5), 0)
})

test('real-time simulation at 30 Hz and 60 Hz advances the same distance in cruise', () => {
  const run = (fps) => {
    const car = new VehicleAnimator({ coords, sharedClock: true })
    car.start()
    car.distance = 40
    for (let i = 0; i < fps; i++) car.tick(1 / fps)
    return car.distance
  }
  assert.ok(Math.abs(run(30) - run(60)) < 1e-8)
})

test('short legs emit both stops once and finish', () => {
  const calls = []
  const car = new VehicleAnimator({
    coords: [[77, 13], [77.000001, 13]], sharedClock: true, pickupDistance: 0,
    onArrivePickup: () => calls.push('pickup'), onArriveDrop: () => calls.push('drop'),
  })
  car.start()
  for (let i = 0; i < 50; i++) car.tick(0.1)
  assert.deepEqual(calls, ['pickup', 'drop'])
  assert.equal(car.status, 'COMPLETED')
})

test('live mode advances toward route-matched fixes and rejects backwards and implausible updates', () => {
  const car = new VehicleAnimator({ coords, sharedClock: true, live: true })
  car.start()
  assert.equal(car.animateTo(coords[1]), true)
  assert.equal(car.distance, 0)
  car.tick(0.5)
  assert.ok(car.distance > 0 && car.distance < 100)
  const beforeBackwards = car.distance
  assert.equal(car.animateTo(coords[0]), false)
  assert.ok(car.distance >= beforeBackwards)
  assert.equal(car.animateTo(coords[2]), false)
  car.tick(0.5)
  assert.ok(car.distance < buildRoute(coords.slice(0, 2)).length)
})

test('live playback is frame-rate independent and duplicate fixes do not restart movement', () => {
  const route = buildRoute([[77, 13], [77.01, 13]])
  const run = (fps) => {
    const car = new VehicleAnimator({ coords: route.coords, sharedClock: true, live: true })
    car.start()
    assert.equal(car.animateTo(route.pointAtDistance(0).position, 1000), true)
    assert.equal(car.animateTo(route.pointAtDistance(100).position, 11_000), true)
    assert.equal(car.animateTo(route.pointAtDistance(100).position, 12_000), true)
    for (let i = 0; i < fps; i += 1) car.tick(1 / fps)
    return car.distance
  }
  const at30 = run(30)
  assert.ok(at30 > 0 && at30 < 100)
  assert.ok(Math.abs(at30 - run(60)) < 0.1)
  assert.ok(Math.abs(at30 - run(120)) < 0.1)
})

test('a delayed GPS update is accepted but never teleports the vehicle', () => {
  const route = buildRoute([[77, 13], [77.01, 13]])
  const car = new VehicleAnimator({ coords: route.coords, sharedClock: true, live: true })
  car.start()
  assert.equal(car.animateTo(route.pointAtDistance(0).position, 1000), true)
  assert.equal(car.animateTo(route.pointAtDistance(300).position, 31_000), true)
  assert.equal(car.distance, 0)
  car.tick(0.1)
  assert.ok(car.distance > 0 && car.distance < 10)
  assert.equal(car.animateTo(route.pointAtDistance(300).position, 31_000), false)
})

test('a live route revision keeps the current marker anchored instead of restarting at route start', () => {
  const car = new VehicleAnimator({ coords, sharedClock: true, live: true })
  car.start()
  car.animateTo(coords[0], 1000)
  car.animateTo(buildRoute(coords).pointAtDistance(100).position, 11_000)
  for (let i = 0; i < 60; i += 1) car.tick(1 / 60)
  const visiblePosition = car.sample.position
  car.setRoute([[77.0002, 13], [77.0015, 13.001], [77.002, 13.003]], null, { preservePosition: visiblePosition })
  assert.ok(haversine(visiblePosition, car.sample.position) < 0.1)
  assert.equal(car.distance, 0)
})
