import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assignedDriverRoute, carpoolItinerary } from './driverCarpool.js'

test('does not select historical routes for an idle or reassigned vehicle', () => {
  const old = { vehicle_id: 1, route_id: 'old', status: 'solved' }
  const current = { vehicle_id: 1, route_id: 'current', status: 'needs_reoptimization' }
  assert.equal(assignedDriverRoute([old, current], { id: 1, assigned_route_id: null }), null)
  assert.equal(assignedDriverRoute([old], { id: 1, assigned_route_id: 'current' }), null)
  assert.equal(assignedDriverRoute([old, current], { id: 1, assigned_route_id: 'current' }), current)
  assert.equal(assignedDriverRoute([{ ...current, status: 'completed' }], { id: 1, assigned_route_id: 'current' }), null)
})

const waypoints = [
  { waypoint_type: 'depot', passenger_ids: [] },
  { waypoint_type: 'pickup', passenger_ids: [1, 2, 3] },
  { waypoint_type: 'destination', passenger_ids: [2] },
  { waypoint_type: 'destination', passenger_ids: [1, 3] },
]

test('keeps genuinely pending stops, even when the preview reaches the destination', () => {
  const view = carpoolItinerary(waypoints, [
    { id: 1, status: 'arriving' },
    { id: 2, status: 'in_progress', carpool_status: 'boarded' },
    { id: 3, status: 'completed' },
  ])
  assert.deepEqual(view.stops.map(stop => stop.riders.map(rider => rider.id)), [[1], [2], [1]])
  assert.equal(view.remainingCount, 2)
  assert.equal(view.boardedCount, 1)
  assert.equal(view.waitingAtBoardedPickup, true)
  assert.equal(view.readyToClose, false)
})

test('co-located pickup waypoints are one visit until both riders board', () => {
  const pickups = [
    { waypoint_type: 'pickup', lat: 13, lng: 77, passenger_ids: [1] },
    { waypoint_type: 'pickup', lat: 13, lng: 77, passenger_ids: [2] },
    { waypoint_type: 'pickup', lat: 14, lng: 77, passenger_ids: [3] },
  ]
  const first = { id: 1, status: 'in_progress', carpool_status: 'boarded' }
  const second = { id: 2, status: 'ready_for_pickup' }
  const third = { id: 3, status: 'assigned' }
  const allWaiting = carpoolItinerary(pickups, [{ id: 1, status: 'assigned' }, second, third])
  assert.deepEqual(allWaiting.stops.map(stop => stop.riders.map(rider => rider.id)), [[1, 2], [3]])
  assert.equal(carpoolItinerary(pickups, [first, second, third]).waitingAtBoardedPickup, true)
  assert.equal(carpoolItinerary(pickups, [first, { ...second, status: 'cancelled' }, third]).waitingAtBoardedPickup, false)
  const boarded = carpoolItinerary(pickups, [first, { ...second, status: 'in_progress', carpool_status: 'boarded' }, third])
  assert.equal(boarded.waitingAtBoardedPickup, false)
  assert.equal(boarded.boardedCount, 2)
  assert.deepEqual(boarded.stops.map(stop => stop.riders.map(rider => rider.id)), [[3]])
})

test('clears terminal stops without mistaking missing ride data for completion', () => {
  const terminal = [{ id: 1, status: 'completed' }, { id: 2, status: 'cancelled' }]
  assert.equal(carpoolItinerary(waypoints, terminal).readyToClose, false)
  const view = carpoolItinerary(waypoints, [...terminal, { id: 3, status: 'completed' }])
  assert.equal(view.readyToClose, true)
  assert.deepEqual(view.stops, [])
})
