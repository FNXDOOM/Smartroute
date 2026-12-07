const ACTIVE_STATUSES = new Set([
  'pending', 'clustered', 'assigned', 'arriving', 'ready_for_pickup', 'in_progress',
])

// The ride history endpoint returns newest first.
export function findActiveRide(rides) {
  return rides.find(ride => ACTIVE_STATUSES.has(ride?.status)) ?? null
}

export function passengerRidePhase(ride) {
  if (ride?.is_shared) {
    if (ride.status === 'arriving') {
      return ride.carpool_status === 'pickup_ready' ? 'at_pickup' : 'on_the_way'
    }
    if (ride.status === 'ready_for_pickup') return 'waiting_to_board'
    if (ride.status === 'in_progress' && ride.carpool_status === 'boarded') return 'waiting_to_depart'
  }
  return ride?.status === 'in_progress' ? 'in_transit' : ride?.status
}
