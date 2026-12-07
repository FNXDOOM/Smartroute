import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findActiveRide, passengerRidePhase } from './passengerActiveRide.js'

test('restores the arriving ride even when newer recent rides were cancelled', () => {
  const active = { id: 10, status: 'arriving' }
  assert.equal(findActiveRide([{ id: 12, status: 'cancelled' }, { id: 11, status: 'cancelled' }, active]), active)
})

test('restores a confirmed pickup and ignores completed or cancelled rides', () => {
  const ready = { id: 9, status: 'ready_for_pickup' }
  assert.equal(findActiveRide([{ status: 'completed' }, ready]), ready)
  assert.equal(findActiveRide([{ status: 'cancelled' }, { status: 'completed' }]), null)
  assert.equal(findActiveRide([]), null)
})

test('a boarded carpool rider waits at pickup until the trip departs', () => {
  assert.equal(passengerRidePhase({ is_shared: true, status: 'arriving', carpool_status: 'pickup_ready' }), 'at_pickup')
  assert.equal(passengerRidePhase({ is_shared: true, status: 'ready_for_pickup', carpool_status: 'passenger_confirmed_pickup_stop' }), 'waiting_to_board')
  assert.equal(passengerRidePhase({ is_shared: true, status: 'in_progress', carpool_status: 'boarded' }), 'waiting_to_depart')
  assert.equal(passengerRidePhase({ is_shared: true, status: 'in_progress', carpool_status: 'in_transit' }), 'in_transit')
  assert.equal(passengerRidePhase({ is_shared: true, status: 'in_progress' }), 'in_transit')
  assert.equal(passengerRidePhase({ is_shared: false, status: 'in_progress' }), 'in_transit')
})
