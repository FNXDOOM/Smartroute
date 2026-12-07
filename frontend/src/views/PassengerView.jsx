import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useAuth } from '@clerk/clerk-react'
import {
  ArrowLeft, ArrowRight, Bike, CarFront, CheckCircle2, ChevronRight, CircleDot,
  Clock, Crown, Loader2, LocateFixed, MapPin, Navigation, Search, Users, X,
} from 'lucide-react'
import { ridesApi, geocodeApi, routingApi, createTrackingWS } from '../services/api.js'
import { apiErrorMessage } from '../services/api.js'
import { useWebSocket } from '../hooks/useWebSocket.js'
import AppMap from '../components/AppMapLazy'
import RazorpayPayment from '../components/RazorpayPayment'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { Progress } from '@/components/ui/progress'
import { ScrollArea } from '@/components/ui/scroll-area'
import { StatusBadge, PageHeader, DashboardEmptyState, LoadingRows, MapLegend } from '@/components/dashboard-shared'
import { findActiveRide, passengerRidePhase } from './passengerActiveRide.js'
import { resolveApproachOrigin, tierVehicleKind } from '../map/ambientFleet.js'
import { buildRoute } from '../map/routeUtils.js'

const RIDE_TIERS = [
  { id: 'swift-x', name: 'SwiftX', desc: 'Affordable shared ride', eta: '3 min', price: '₹12–15', Icon: CarFront, seats: 4 },
  { id: 'swift-xl', name: 'SwiftXL', desc: 'Extra space, small group', eta: '6 min', price: '₹18–22', Icon: Users, seats: 6 },
  { id: 'swift-lux', name: 'Lux Black', desc: 'Premium, top-rated driver', eta: '8 min', price: '₹32–40', Icon: Crown, seats: 4 },
  { id: 'swift-moto', name: 'Moto', desc: 'Fast, budget solo', eta: '2 min', price: '₹6–9', Icon: Bike, seats: 1 },
]

const RIDE_STAGES = ['pending', 'clustered', 'assigned', 'arriving', 'in_progress', 'completed']
const RIDE_STAGE_LABELS = { pending: 'Requested', clustered: 'Clustered', assigned: 'Assigned', arriving: 'Arriving', ready_for_pickup: 'At pickup', in_progress: 'In transit', completed: 'Delivered' }
const DEFAULT_MAP_CENTER = [12.9784, 77.6408]
const EMPTY_ROUTE_GEOMETRY = []
const CARPOOL_PICKUP_LABELS = {
  on_the_way: 'Driver on the way',
  at_pickup: 'Driver at pickup',
  waiting_to_board: 'Waiting to board',
  waiting_to_depart: 'On board · waiting to leave',
}

function rideStageLabel(ride, status = ride.status) {
  if (status === ride.status) {
    const label = CARPOOL_PICKUP_LABELS[passengerRidePhase(ride)]
    if (label) return label
  }
  if (status === 'pending' && ride.is_shared) return 'Finding riders'
  if (status === 'clustered') return 'Finding driver'
  return RIDE_STAGE_LABELS[status] || status.replace(/_/g, ' ')
}

export default function PassengerView({ view, setView, toast }) {
  const [trips,    setTrips]    = useState([])
  const [loading,  setLoading]  = useState(true)
  const [selected, setSelected] = useState('swift-x')
  const [pickup,   setPickup]   = useState('')
  const [dest,     setDest]     = useState('')
  const [booking,  setBooking]  = useState(false)
  const [activeRide, setActiveRide] = useState(null)
  const [viewingRide, setViewingRide] = useState(null)
  const [rideVehicle, setRideVehicle] = useState(null)
  const [vehicles, setVehicles] = useState([])
  const [pickupPoint, setPickupPoint] = useState(null)
  const [destinationPoint, setDestinationPoint] = useState(null)
  const [routePreview, setRoutePreview] = useState(null)
  const [routeGeometry, setRouteGeometry] = useState([])
  const [routeEstimate, setRouteEstimate] = useState(null)
  const [pickupWalkMeters, setPickupWalkMeters] = useState(null)
  const [suggestions, setSuggestions] = useState([])
  const [suggestionField, setSuggestionField] = useState(null)
  const [pickupConfirmed, setPickupConfirmed] = useState(false)
  const [destinationConfirmed, setDestinationConfirmed] = useState(false)
  const [locationError, setLocationError] = useState('')
  const [geocoding, setGeocoding] = useState(false)
  const [gpsActive, setGpsActive] = useState(false)
  const [gpsLoading, setGpsLoading] = useState(false)
  const [mapPick, setMapPick] = useState(null)
  const [trafficRouting, setTrafficRouting] = useState(false)
  const [sharedRide, setSharedRide] = useState(false)
  const [approachRoute, setApproachRoute] = useState(null)
  const [trackingNow, setTrackingNow] = useState(Date.now)
  const pollRef = useRef(null)
  const dismissTimeoutRef = useRef(null)
  const gpsWatchRef = useRef(null)
  const mapPickRef = useRef(null)
  const { getToken } = useAuth()

  const handleTrackingMessage = useCallback((message) => {
    if (message.type === 'tracking_snapshot') {
      setVehicles(Array.isArray(message.vehicles) ? message.vehicles : [])
    } else if (message.type === 'vehicle_location_update' && message.vehicle) {
      setVehicles(prev => prev.some(v => v.id === message.vehicle.id)
        ? prev.map(v => v.id === message.vehicle.id ? { ...v, ...message.vehicle } : v)
        : [...prev, message.vehicle])
      const fixTimestamp = Date.parse(message.event?.created_at)
      setRideVehicle((prev) => {
        if (prev?.id !== message.vehicle.id) return prev
        if (!ROUTED_TRACKING) return { ...prev, ...message.vehicle }
        if (Number.isFinite(fixTimestamp) && fixTimestamp <= (prev.fixTimestamp ?? -Infinity)) return prev
        return { ...prev, ...message.vehicle, fixTimestamp }
      })
    }
  }, [])

  useWebSocket(createTrackingWS, getToken, handleTrackingMessage, true)

  const stopGpsWatch = useCallback(() => {
    if (gpsWatchRef.current === null) return
    navigator.geolocation.clearWatch(gpsWatchRef.current)
    gpsWatchRef.current = null
  }, [])
  useEffect(() => stopGpsWatch, [stopGpsWatch])
  useEffect(() => () => { mapPickRef.current = null }, [])

  useEffect(() => {
    const query = suggestionField === 'pickup' ? pickup : dest
    if (!suggestionField || query.trim().length < 3) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      geocodeApi.suggest(query.trim(), gpsActive ? pickupPoint : undefined)
        .then(results => { if (!cancelled) setSuggestions(results) })
        .catch(() => { if (!cancelled) setSuggestions([]) })
    }, 350)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [pickup, dest, suggestionField, gpsActive, pickupPoint])

  const updateMapPick = (pick) => {
    mapPickRef.current = pick
    setMapPick(pick)
  }

  const toggleMapPick = (field) => {
    updateMapPick(mapPick?.field === field ? null : { field, pending: false })
    setSuggestionField(null)
    setSuggestions([])
    setLocationError('')
  }

  const useCurrentLocation = () => {
    if (!navigator.geolocation) {
      setLocationError('GPS is not available in this browser.')
      return
    }
    if (mapPickRef.current?.field === 'pickup') updateMapPick(null)
    stopGpsWatch()
    setGpsLoading(true)
    setLocationError('')
    let reverseRequested = false
    let pickupLabel = 'Current location'
    const onPosition = (position) => {
      if (gpsWatchRef.current !== watchId) return
      const { latitude, longitude } = position.coords
      setPickupPoint({ lat: latitude, lng: longitude })
      if (!reverseRequested) {
        reverseRequested = true
        geocodeApi.reverse(latitude, longitude).then(({ label }) => {
          if (gpsWatchRef.current !== watchId) return
          pickupLabel = label || pickupLabel
          setPickup(pickupLabel)
        }).catch(() => {
          if (gpsWatchRef.current !== watchId) return
          setGpsActive(false)
          setLocationError('SmartRoute currently operates only in India.')
        })
      }
      setPickup(pickupLabel)
      setGpsActive(true)
      setPickupConfirmed(true)
      setSuggestionField(null)
      setGpsLoading(false)
    }
    const onError = (error) => {
      if (gpsWatchRef.current !== watchId) return
      setGpsActive(false)
      setGpsLoading(false)
      setLocationError(error?.code === 1 ? 'Location permission was denied.' : 'Unable to determine your current location.')
    }
    const watchId = navigator.geolocation.watchPosition(onPosition, onError, { enableHighAccuracy: true, timeout: 10000, maximumAge: 10000 })
    gpsWatchRef.current = watchId
  }

  const selectLocation = (field, point) => {
    if (mapPickRef.current?.field === field) updateMapPick(null)
    if (field === 'pickup') {
      stopGpsWatch()
      setPickupPoint(point)
      setPickup(point.label)
      setPickupConfirmed(true)
      setGpsActive(false)
      setGpsLoading(false)
    } else {
      setDestinationPoint(point)
      setDest(point.label)
      setDestinationConfirmed(true)
    }
    setSuggestionField(null)
    setSuggestions([])
    setLocationError('')
  }

  const searchLocation = async (field) => {
    const query = field === 'pickup' ? pickup : dest
    if (!query.trim() || geocoding) return
    if (mapPickRef.current?.field === field) updateMapPick(null)
    setGeocoding(true)
    setLocationError('')
    try {
      const point = await geocodeApi.search(query.trim())
      selectLocation(field, point)
    } catch (error) {
      setLocationError(apiErrorMessage(error, error?.message) || 'Location not found')
    } finally {
      setGeocoding(false)
    }
  }

  const chooseLocationOnMap = async (lat, lng) => {
    const pick = mapPickRef.current
    if (!pick || pick.pending) return
    const request = { field: pick.field, pending: true }
    updateMapPick(request)
    setLocationError('')

    const fallback = { lat, lng, label: `Map location (${lat.toFixed(5)}, ${lng.toFixed(5)})` }
    let point
    if (pick.field === 'pickup') {
      try {
        const snapped = await geocodeApi.nearestRoad(lat, lng)
        if (mapPickRef.current !== request) return
        const { label } = await geocodeApi.reverse(snapped.lat, snapped.lng)
        point = { lat: snapped.lat, lng: snapped.lng, label: label || fallback.label }
      } catch {
        // Keep the clicked point if road snapping or its address lookup fails.
      }
    }
    if (mapPickRef.current !== request) return
    try {
      if (!point) {
        const { label } = await geocodeApi.reverse(lat, lng)
        point = { ...fallback, label: label || fallback.label }
      }
    } catch (error) {
      if (mapPickRef.current !== request) return
      if (error?.response?.status === 422) {
        setLocationError(apiErrorMessage(error, `Choose a ${pick.field} within India.`))
        updateMapPick(pick)
        return
      }
    }
    if (mapPickRef.current === request) selectLocation(pick.field, point || fallback)
  }

  useEffect(() => {
    let cancelled = false
    ridesApi.getMyRides()
      .then(data => {
        if (cancelled) return
        const rides = Array.isArray(data) ? data : []
        setTrips(rides)
        setActiveRide(current => current ?? findActiveRide(rides))
      })
      .catch(() => { /* Booking remains available if ride history cannot load. */ })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const activeRideId = activeRide?.id
  const activeRideStatus = activeRide?.status
  const ridePhase = passengerRidePhase(activeRide)
  const waitingAtPickup = activeRideStatus === 'ready_for_pickup'
    || ridePhase === 'at_pickup' || ridePhase === 'waiting_to_depart'
  const activeVehicleRouteId = rideVehicle?.assigned_route_id
  const activePickupLat = activeRide?.pickup_lat
  const activePickupLng = activeRide?.pickup_lng
  const activeDestinationLat = activeRide?.dest_lat
  const activeDestinationLng = activeRide?.dest_lng

  const pickupLat = pickupPoint?.lat
  const pickupLng = pickupPoint?.lng
  const destinationLat = destinationPoint?.lat
  const destinationLng = destinationPoint?.lng
  const previewRequest = useMemo(() => {
    if (activeRideId || !pickupConfirmed || !destinationConfirmed) return null
    return {
      from: { lat: pickupLat, lng: pickupLng },
      to: { lat: destinationLat, lng: destinationLng },
      traffic: trafficRouting,
    }
  }, [activeRideId, pickupConfirmed, destinationConfirmed, pickupLat, pickupLng, destinationLat, destinationLng, trafficRouting])

  useEffect(() => {
    if (!previewRequest) return undefined
    let cancelled = false
    const { from, to, traffic } = previewRequest
    routingApi.route(from, to, { traffic })
      .then(route => {
        if (!cancelled) setRoutePreview({ request: previewRequest, route })
      })
      .catch(() => { /* A failed preview leaves booking validation available. */ })
    return () => { cancelled = true }
  }, [previewRequest])

  const previewEstimate = routePreview?.request === previewRequest ? routePreview.route : null
  const displayedEstimate = activeRide ? routeEstimate : previewEstimate
  const displayedGeometry = activeRide ? routeGeometry : previewEstimate?.geometry ?? EMPTY_ROUTE_GEOMETRY

  useEffect(() => {
    if (!activeRideId) return undefined
    let cancelled = false
    const loadRoute = async () => {
      try {
        const pooled = await ridesApi.getRoute(activeRideId)
        if (cancelled) return
        if (pooled?.geometry?.length > 1) {
          setRouteGeometry(pooled.geometry)
          setPickupWalkMeters(pooled.my_pickup_walk_meters ?? null)
          setRouteEstimate({
            geometry: pooled.geometry,
            planned: true,
            distanceMeters: pooled.total_distance_meters || 0,
            durationSeconds: pooled.estimated_duration_seconds || 0,
            pickupStop: pooled.my_pickup_stop_lat != null && pooled.my_pickup_stop_lng != null
              ? { lat: pooled.my_pickup_stop_lat, lng: pooled.my_pickup_stop_lng }
              : null,
          })
          return
        }
      } catch {
        // No optimized route yet; use the direct preview below.
      }
      try {
        const direct = await routingApi.route(
          { lat: activePickupLat, lng: activePickupLng },
          { lat: activeDestinationLat, lng: activeDestinationLng },
          { traffic: trafficRouting },
        )
        if (cancelled) return
        setRouteEstimate(direct)
        setRouteGeometry(direct?.geometry?.length > 1 ? direct.geometry : [])
        setPickupWalkMeters(null)
      } catch {
        if (!cancelled) {
          setRouteGeometry([])
          setPickupWalkMeters(null)
        }
      }
    }
    void loadRoute()
    return () => { cancelled = true }
  }, [activeDestinationLat, activeDestinationLng, activePickupLat, activePickupLng, activeRideId, activeRideStatus, activeVehicleRouteId, trafficRouting])

  const rideVehicleId = rideVehicle?.id
  const rideVehicleLat = rideVehicle?.lat
  const rideVehicleLng = rideVehicle?.lng
  const approachTargetLat = routeEstimate?.pickupStop?.lat ?? activePickupLat
  const approachTargetLng = routeEstimate?.pickupStop?.lng ?? activePickupLng

  useEffect(() => {
    if (!activeRideId || !rideVehicleId || waitingAtPickup || !['assigned', 'arriving'].includes(activeRideStatus)) return undefined
    if (!Number.isFinite(approachTargetLat) || !Number.isFinite(approachTargetLng)) return undefined
    const target = { lat: approachTargetLat, lng: approachTargetLng }
    const origin = resolveApproachOrigin({ lat: rideVehicleLat, lng: rideVehicleLng }, target, 750)
    if (!origin) return undefined
    const key = `${activeRideId}:${rideVehicleId}:${approachTargetLat.toFixed(4)}:${approachTargetLng.toFixed(4)}`
    let cancelled = false
    routingApi.route(origin, target, { traffic: trafficRouting })
      .then((res) => {
        if (cancelled) return
        const geometry = res?.geometry?.length > 1
          ? res.geometry
          : [[origin.lng, origin.lat], [target.lng, target.lat]]
        setApproachRoute({ key, path: geometry, durationSeconds: res?.durationSeconds || 150 })
      })
      .catch(() => {
        if (cancelled) return
        setApproachRoute({
          key,
          path: [[origin.lng, origin.lat], [target.lng, target.lat]],
          durationSeconds: 150,
        })
      })
    return () => { cancelled = true }
  }, [activeRideId, activeRideStatus, waitingAtPickup, rideVehicleId, rideVehicleLat, rideVehicleLng, approachTargetLat, approachTargetLng, trafficRouting])

  useEffect(() => {
    if (!activeRideId || !rideVehicleId) return undefined
    const timer = setInterval(() => setTrackingNow(Date.now()), 2000)
    return () => clearInterval(timer)
  }, [activeRideId, rideVehicleId])

  const clearActiveRideState = useCallback(() => {
    if (dismissTimeoutRef.current) { clearTimeout(dismissTimeoutRef.current); dismissTimeoutRef.current = null }
    setActiveRide(null); setRideVehicle(null); setApproachRoute(null)
    setRouteGeometry([]); setRouteEstimate(null); setPickupWalkMeters(null)
  }, [])

  useEffect(() => {
    if (!activeRideId) { clearInterval(pollRef.current); return undefined }
    let cancelled = false
    let inFlight = false
    const poll = async () => {
      if (inFlight || cancelled) return
      inFlight = true
      try {
        const r = await ridesApi.getById(activeRideId)
        if (cancelled) return
        setActiveRide(r)
        setTrips(prev => prev.map(t => t.id === r.id ? r : t))
        if (r.status === 'completed' || r.status === 'cancelled') {
          clearInterval(pollRef.current)
          setRideVehicle(null)
          if (r.status === 'completed') toast('success', 'Ride completed!', 'Tap Dismiss to book a new ride.')
          else toast('info', 'Ride ' + r.status)
          // Keep completed fares available until the passenger dismisses them.
          if (r.status === 'completed') return
          // Auto-dismiss cancelled rides.
          if (dismissTimeoutRef.current) clearTimeout(dismissTimeoutRef.current)
          dismissTimeoutRef.current = setTimeout(() => {
            setActiveRide(null); setRideVehicle(null)
            setRouteGeometry([]); setRouteEstimate(null)
            dismissTimeoutRef.current = null
          }, 8000)
          return
        }
        // Vehicle lookup is optional: missing telemetry must not hide trip status or payment.
        const vehicle = await ridesApi.getVehicle(activeRideId)
        if (!cancelled) setRideVehicle(previous => {
          const sameVehicle = previous?.id === vehicle?.id && previous?.assigned_route_id === vehicle?.assigned_route_id
          if (ROUTED_TRACKING && sameVehicle && Number.isFinite(previous?.fixTimestamp)) {
            if (Date.now() - previous.fixTimestamp < 20_000) {
              return { ...vehicle, lat: previous.lat, lng: previous.lng, fixTimestamp: previous.fixTimestamp }
            }
            const moved = vehicle.lat !== previous.lat || vehicle.lng !== previous.lng
            return { ...vehicle, fixTimestamp: moved ? Date.now() : previous.fixTimestamp }
          }
          return vehicle
        })
      } catch (error) { void error }
      finally { inFlight = false }
    }
    poll()
    pollRef.current = setInterval(poll, 4000)
    return () => {
      cancelled = true
      clearInterval(pollRef.current)
      if (dismissTimeoutRef.current) { clearTimeout(dismissTimeoutRef.current); dismissTimeoutRef.current = null }
    }
  }, [activeRideId, toast])

  const handleBook = async () => {
    if (geocoding || mapPickRef.current?.pending) return
    if (!dest.trim()) { toast('warning','Enter a destination'); return }
    if (!pickupConfirmed || !pickupPoint) { toast('warning','Choose a pickup suggestion or use GPS'); return }
    if (!destinationConfirmed || !destinationPoint) { toast('warning','Choose a destination suggestion'); return }
    updateMapPick(null)
    setBooking(true)
    const tier = RIDE_TIERS.find(t=>t.id===selected)
    try {
      setGeocoding(true)
      const resolvedPickup = pickupPoint
      const resolvedDestination = destinationPoint
      const route = await routingApi.route(resolvedPickup, resolvedDestination, { traffic: trafficRouting })
      setLocationError('')
      const ride = await ridesApi.create({
        pickup_lat: resolvedPickup.lat, pickup_lng: resolvedPickup.lng,
        dest_lat: resolvedDestination.lat, dest_lng: resolvedDestination.lng,
        pickup_label: pickup, destination_label: dest,
        ride_option_id: selected,
        ride_option_name: tier?.name,
        ride_option_price: tier?.price,
        is_shared: sharedRide,
      })
      if (dismissTimeoutRef.current) { clearTimeout(dismissTimeoutRef.current); dismissTimeoutRef.current = null }
      setRouteEstimate(route)
      setRouteGeometry(route?.geometry?.length > 1 ? route.geometry : EMPTY_ROUTE_GEOMETRY)
      setPickupWalkMeters(null)
      setActiveRide(ride)
      setTrips(prev => [ride, ...prev.filter(t => t.id !== ride.id)])
      toast('success','Ride Requested!', sharedRide ? 'Finding nearby riders to pool with…' : 'Matching you with a private ride…')
    } catch(e) { toast('error','Booking failed', apiErrorMessage(e, e?.message)||'') }
    finally { setBooking(false); setGeocoding(false) }
  }

  const handleCancel = async () => {
    if (!activeRide) return
    try {
      await ridesApi.cancel(activeRide.id)
      clearActiveRideState()
      setTrips(prev => prev.map(t => t.id===activeRide.id?{...t,status:'cancelled'}:t))
      toast('info','Ride cancelled')
    } catch(e) { toast('error','Cannot cancel', apiErrorMessage(e, '')) }
  }

  const confirmPickup = async () => {
    if (!activeRide) return
    try {
      const ride = await ridesApi.confirmPickup(activeRide.id)
      setActiveRide(ride)
      setTrips(prev => prev.map(t => t.id === ride.id ? ride : t))
      toast('success', 'Driver notified', 'Wait at the pickup point until your driver is ready for you to board.')
    } catch (error) {
      toast('error', 'Could not notify your driver', apiErrorMessage(error, ''))
    }
  }

  // Only active trips take over Home booking card.
  const openTrip = useCallback((trip) => {
    if (['completed', 'cancelled'].includes(trip.status)) {
      setViewingRide(trip)
    } else {
      setActiveRide(trip)
    }
    setView('trip-detail')
  }, [setView])

  const pickupCoords = pickupConfirmed ? { ...pickupPoint, label: pickup } : null
  const destCoords = destinationConfirmed ? destinationPoint : null
  const mapVehicle = rideVehicle
  const displayVehicle = mapVehicle || null
  const isRideActive = !!activeRide && !['completed', 'cancelled'].includes(activeRide.status)
  const mapPickupPulse = !!activeRide && ['pending', 'clustered'].includes(activeRide.status)
  const mapDestination = activeRide ? { lat: activeRide.dest_lat, lng: activeRide.dest_lng, label: activeRide.destination_label } : destCoords
  const hasLiveGpsMotion = Number.isFinite(rideVehicle?.fixTimestamp) && (trackingNow - rideVehicle.fixTimestamp) < 25_000

  const pickupStopCoords = useMemo(() => (
    routeEstimate?.pickupStop
      || (activeRide ? { lat: activeRide.pickup_lat, lng: activeRide.pickup_lng } : null)
  ), [routeEstimate?.pickupStop, activeRide])
  const mapPickup = activeRide
    ? { ...pickupStopCoords, label: pickupWalkMeters > 1 ? 'Carpool pickup point' : activeRide.pickup_label }
    : pickupCoords

  const fallbackVehicleAnimation = useMemo(() => {
    if (!isRideActive || !rideVehicle || hasLiveGpsMotion || waitingAtPickup) return null
    const animatedVehicle = {
      ...rideVehicle,
      vehicle_type: rideVehicle.vehicle_type || activeRide?.ride_option_id,
      status: 'active',
    }
    if (activeRide.status === 'assigned' || activeRide.status === 'arriving') {
      if (!pickupStopCoords) return null
      const origin = resolveApproachOrigin(rideVehicle, pickupStopCoords, 750)
      if (!origin) return null
      const approachKey = `${activeRide.id}:${rideVehicle.id}:${pickupStopCoords.lat.toFixed(4)}:${pickupStopCoords.lng.toFixed(4)}`
      const path = approachRoute?.key === approachKey && approachRoute.path?.length > 1
        ? approachRoute.path
        : [[origin.lng, origin.lat], [pickupStopCoords.lng, pickupStopCoords.lat]]
      return {
        key: `pickup-${approachKey}-${path.length}`,
        vehicleId: rideVehicle.id,
        vehicle: animatedVehicle,
        path,
        durationMs: 22_000,
        loop: false,
        drawTrail: false,
        preserveRouteProgress: true,
      }
    }
    if (ridePhase === 'in_transit') {
      const tripPath = routeGeometry.length > 1
        ? routeGeometry
        : [[activeRide.pickup_lng, activeRide.pickup_lat], [activeRide.dest_lng, activeRide.dest_lat]]
      let startProgress = 0
      if (routeEstimate?.planned && pickupStopCoords && tripPath.length > 1) {
        const built = buildRoute(tripPath)
        if (built.length > 0) {
          const projected = built.project([pickupStopCoords.lng, pickupStopCoords.lat])
          if (projected.offset < 120) {
            const ratio = projected.distance / built.length
            if (ratio < 0.85) startProgress = ratio
          }
        }
      }
      const durationMs = Math.min(75_000, Math.max(20_000, (routeEstimate?.durationSeconds || 240) * 140))
      return {
        key: `trip-${activeRide.id}-${rideVehicle.id}-${tripPath.length}-${tripPath[0].join(',')}-${tripPath.at(-1).join(',')}`,
        vehicleId: rideVehicle.id,
        vehicle: animatedVehicle,
        path: tripPath,
        startProgress,
        durationMs,
        loop: false,
        drawTrail: true,
        color: '#18181b',
        preserveRouteProgress: true,
      }
    }
    return null
  }, [isRideActive, rideVehicle, hasLiveGpsMotion, waitingAtPickup, activeRide, ridePhase, pickupStopCoords, approachRoute, routeGeometry, routeEstimate])

  const ambientCenterLat = mapPickup?.lat ?? DEFAULT_MAP_CENTER[0]
  const ambientCenterLng = mapPickup?.lng ?? DEFAULT_MAP_CENTER[1]
  const ambientHomeFleet = useMemo(() => {
    if (isRideActive && rideVehicle) return null
    return {
      enabled: true,
      center: [ambientCenterLat, ambientCenterLng],
      count: 7,
      preferredKind: tierVehicleKind(activeRide?.ride_option_id || selected),
      keyPrefix: activeRide ? `searching-${activeRide.id}` : 'home',
    }
  }, [isRideActive, rideVehicle, activeRide, ambientCenterLat, ambientCenterLng, selected])

  const effectiveDisplayVehicle = useMemo(() => {
    if (!displayVehicle) return null
    if (!hasLiveGpsMotion && waitingAtPickup && pickupStopCoords) {
      return { ...displayVehicle, lat: pickupStopCoords.lat, lng: pickupStopCoords.lng }
    }
    return displayVehicle
  }, [displayVehicle, hasLiveGpsMotion, waitingAtPickup, pickupStopCoords])

  const trackedMapVehicle = effectiveDisplayVehicle && passengerTrackingVehicle(
    effectiveDisplayVehicle, activeRide, routeEstimate?.planned && routeEstimate.geometry === routeGeometry,
  )

  if (view === 'trips') return <TripsView trips={trips} loading={loading} setView={setView} onOpenTrip={openTrip} title="My Trips" />
  if (view === 'recent-rides') return <TripsView trips={trips} loading={loading} setView={setView} onOpenTrip={openTrip} title="Recent Rides" />
  if (view === 'trip-detail') {
    const detailRide = activeRide || viewingRide
    return detailRide
      ? <TripDetail ride={detailRide} vehicle={activeRide ? rideVehicle : null} onCancel={handleCancel} onBack={() => { setViewingRide(null); setView('home') }} />
      : <div className="p-7"><Button variant="ghost" size="sm" onClick={() => setView('home')}><ArrowLeft className="h-4 w-4" /> Back home</Button></div>
  }
  if (view === 'tracking') {
    return (
      <TrackingView
        key={activeRide?.id}
        ride={activeRide}
        pickupCoords={mapPickup}
        pickupWalkMeters={pickupWalkMeters}
        onConfirmPickup={confirmPickup}
        vehicle={effectiveDisplayVehicle}
        routeGeometry={routeGeometry}
        planned={routeEstimate?.planned && routeEstimate.geometry === routeGeometry}
        vehicleAnimation={fallbackVehicleAnimation}
        hasLiveGpsMotion={hasLiveGpsMotion}
        ambientFleet={ambientHomeFleet}
        onBack={() => setView('home')}
      />
    )
  }

  const mapFocus = mapPickup || mapDestination
  const mapCenter = mapPickup && mapDestination
    ? [(mapPickup.lat + mapDestination.lat) / 2, (mapPickup.lng + mapDestination.lng) / 2]
    : mapFocus ? [mapFocus.lat, mapFocus.lng] : DEFAULT_MAP_CENTER

  const activeStageIndex = activeRide ? RIDE_STAGES.indexOf(activeRide.status === 'ready_for_pickup' ? 'arriving' : activeRide.status) : -1
  const activeProgress = activeRide ? Math.max(0, Math.min(100, ((activeStageIndex + 1) / RIDE_STAGES.length) * 100)) : 0

  return (
    <div className="booking-layout relative flex min-h-0 flex-1 flex-col overflow-hidden lg:block">
      {/* ── Floating booking panel: bottom sheet on mobile, floating card on desktop ── */}
      <div className="relative z-10 order-2 flex min-h-0 flex-1 flex-col lg:pointer-events-none lg:absolute lg:bottom-6 lg:left-6 lg:top-6 lg:order-none lg:w-[400px] lg:flex-none">
      <ScrollArea className="booking-panel pointer-events-auto max-h-[62dvh] w-full min-h-0 flex-1 overflow-y-auto rounded-t-[16px] border-t border-[#E2E2E2] bg-white shadow-[0_-8px_30px_rgba(0,0,0,0.12)] lg:max-h-none lg:h-full lg:rounded-2xl lg:border lg:bg-white lg:shadow-[0_8px_24px_rgba(0,0,0,0.12)] dark:border-[#333333] dark:bg-[#1F1F1F]">
        <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-[#D6D6D6] lg:hidden" aria-hidden="true" />
        <div className="flex flex-col gap-5 p-5 md:p-7">
          <div>
            <p className="uber-eyebrow mb-1.5">Request a ride</p>
            <h2 className="text-[28px] font-bold leading-tight tracking-[-0.02em]">Where to?</h2>
            <p className="mt-1 text-[14px] text-[#6B6B6B] dark:text-[#AFAFAF]">Flat fares · No surge · Shared options</p>
          </div>

          {/* Active booking — 6-stage stepper */}
          {activeRide && (
            <Card className="border-black shadow-none dark:border-white">
              <CardContent className="space-y-3 p-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8A8A8A]">Active booking</p>
                    <p className="mt-1 truncate text-[15px] font-bold tracking-[-0.01em]">Ride #{activeRide.id} · {activeRide.ride_option_name || 'SwiftX'}</p>
                    <p className="mt-0.5 text-[12px] font-medium text-[#6B6B6B] dark:text-[#AFAFAF]">{activeRide.is_shared === false ? 'Private ride' : 'Carpool'}</p>
                  </div>
                    <StatusBadge status={activeRide.status} label={rideStageLabel(activeRide)} />
                </div>

                <div>
                  <Progress value={activeProgress} className="h-1.5 bg-[#EEEEEE] dark:bg-[#333333]" aria-label={`Ride stage ${activeStageIndex + 1} of ${RIDE_STAGES.length}`} />
                  <ol className="mt-2.5 grid grid-cols-3 gap-1 sm:grid-cols-6" aria-label="Ride progress">
                    {RIDE_STAGES.map((key, idx) => {
                      const passed = activeStageIndex >= idx
                      const current = activeStageIndex === idx
                      return (
                        <li key={key} className="flex min-w-0 flex-col items-center gap-1 text-center">
                          <span
                            className={cn(
                              'flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold',
                              current ? 'bg-black text-white ring-2 ring-black/20 dark:bg-white dark:text-black dark:ring-white/30'
                                : passed ? 'bg-black text-white dark:bg-white dark:text-black'
                                  : 'bg-[#EEEEEE] text-[#8A8A8A] dark:bg-[#333333] dark:text-[#8A8A8A]',
                            )}
                            aria-current={current ? 'step' : undefined}
                          >
                            {passed && !current ? <CheckCircle2 className="h-3 w-3" /> : idx + 1}
                          </span>
                          <span className={cn('hidden truncate text-[10px] font-medium leading-tight sm:block', current ? 'text-black dark:text-white' : passed ? 'text-[#333333] dark:text-[#E2E2E2]' : 'text-[#8A8A8A]')}>
                            {rideStageLabel(activeRide, key)}
                          </span>
                          <span className={cn('truncate text-[10px] font-medium leading-tight sm:hidden', current ? 'text-black dark:text-white' : 'text-[#8A8A8A]')}>
                            {current ? rideStageLabel(activeRide, key) : idx + 1}
                          </span>
                        </li>
                      )
                    })}
                  </ol>
                </div>

                {displayVehicle && (
                  <div className="flex items-center gap-3 rounded-xl border border-[#E2E2E2] bg-[#F6F6F6] p-3 dark:border-[#333333] dark:bg-[#2A2A2A]">
                    <Avatar className="h-10 w-10 shrink-0 rounded-lg">
                      <AvatarFallback className="rounded-lg bg-black text-[13px] font-bold text-white dark:bg-white dark:text-black">{mapVehicle ? 'RK' : 'D'}</AvatarFallback>
                    </Avatar>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-[13px] font-semibold">
                          {mapVehicle ? 'Rajesh Kumar' : 'Your driver'}
                          {mapVehicle && <span className="ml-1.5 text-[12px] font-semibold text-black dark:text-white">★ 4.9</span>}
                        </p>
                        <Badge variant="secondary" className="shrink-0 font-mono text-[11px]">{displayVehicle.license_plate}</Badge>
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-[#6B6B6B] dark:text-[#AFAFAF]">{mapVehicle ? 'Live vehicle location' : 'Waiting for driver location'}</p>
                    </div>
                  </div>
                )}

                {isRideActive ? (
                  <div className="flex flex-col gap-2">
                    <CarpoolPickupInstructions phase={ridePhase} walkMeters={pickupWalkMeters} onConfirm={confirmPickup} />
                    {/* Razorpay fare payment — backend-verified; success only
                        after POST /payments/verify confirms it. */}
                    <div className="flex gap-2">
                      <Button className="flex-1" size="sm" onClick={() => setView('tracking')}>
                        <Navigation className="h-3.5 w-3.5" /> Fullscreen tracking
                      </Button>
                      <Button variant="outline" size="sm" onClick={handleCancel} className="text-destructive hover:text-destructive">
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {activeRide.status === 'completed' && <RazorpayPayment
                      key={activeRide.id}
                      rideRequest={activeRide}
                      rideOptionId={activeRide.ride_option_id}
                      rideOptionName={activeRide.ride_option_name || 'ride fare'}
                      onPaid={() => toast('success', 'Payment successful!', 'Your ride fare has been received.')}
                    />}
                    <Button className="w-full" size="sm" onClick={clearActiveRideState}>Dismiss · Book new ride</Button>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Pickup / destination */}
          <div className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="pickup-input" className="text-[13px] font-semibold">Pickup</Label>
              <div className="flex min-h-[52px] items-center gap-2.5 rounded-lg border border-[#D6D6D6] bg-white px-4 transition-[border-color,box-shadow] duration-150 focus-within:border-black focus-within:ring-[3px] focus-within:ring-black/10 dark:border-[#333333] dark:bg-[#1F1F1F] dark:focus-within:border-white dark:focus-within:ring-white/15">
                <MapPin className="h-[18px] w-[18px] shrink-0 text-[#6B6B6B]" aria-hidden="true" />
                <Input
                  id="pickup-input"
                  value={pickup}
                  onFocus={() => setSuggestionField('pickup')}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void searchLocation('pickup') } }}
                  onChange={e => {
                    stopGpsWatch()
                    setPickup(e.target.value)
                    setSuggestions([])
                    setSuggestionField('pickup')
                    setPickupConfirmed(false)
                    setGpsActive(false)
                    setGpsLoading(false)
                    if (mapPickRef.current?.field === 'pickup') updateMapPick(null)
                  }}
                  placeholder="Pickup location"
                  className="h-[50px] border-0 bg-transparent px-0 shadow-none hover:border-transparent focus-visible:border-transparent focus-visible:ring-0"
                  autoComplete="off"
                />
              </div>
              <div className="flex items-center justify-end gap-1">
                <MapPickButton field="pickup" active={mapPick?.field === 'pickup'} disabled={geocoding} onClick={toggleMapPick} />
                <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-[12px] font-medium" onClick={useCurrentLocation} disabled={gpsLoading}>
                  <LocateFixed className="h-3.5 w-3.5" />{gpsLoading ? 'Locating…' : gpsActive ? 'GPS on' : 'Use GPS'}
                </Button>
              </div>
            </div>
            {suggestionField === 'pickup' && suggestions.length > 0 && (
              <SuggestionList items={suggestions} onChoose={point => selectLocation('pickup', point)} />
            )}
            <div className="space-y-2">
              <Label htmlFor="dest-input" className="text-[13px] font-semibold">Destination</Label>
              <div className="flex min-h-[52px] items-center gap-2.5 rounded-lg border border-[#D6D6D6] bg-white px-4 transition-[border-color,box-shadow] duration-150 focus-within:border-black focus-within:ring-[3px] focus-within:ring-black/10 dark:border-[#333333] dark:bg-[#1F1F1F] dark:focus-within:border-white dark:focus-within:ring-white/15">
                <Search className="h-[18px] w-[18px] shrink-0 text-[#6B6B6B]" aria-hidden="true" />
                <Input
                  id="dest-input"
                  value={dest}
                  onFocus={() => setSuggestionField('destination')}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void searchLocation('destination') } }}
                  onChange={e => {
                    setDest(e.target.value)
                    setSuggestions([])
                    setSuggestionField('destination')
                    setDestinationConfirmed(false)
                    setDestinationPoint(null)
                    if (mapPickRef.current?.field === 'destination') updateMapPick(null)
                  }}
                  placeholder="Where to?"
                  className="h-[50px] border-0 bg-transparent px-0 shadow-none hover:border-transparent focus-visible:border-transparent focus-visible:ring-0"
                  autoComplete="off"
                />
              </div>
              <div className="flex justify-end">
                <MapPickButton field="destination" active={mapPick?.field === 'destination'} disabled={geocoding} onClick={toggleMapPick} />
              </div>
            </div>
            {suggestionField === 'destination' && suggestions.length > 0 && (
              <SuggestionList items={suggestions} onChoose={point => selectLocation('destination', point)} />
            )}
            {locationError && <p role="alert" className="rounded-lg border border-[#D93025]/25 bg-[#D93025]/10 px-3 py-2 text-[13px] text-[#D93025]">{locationError}</p>}
          </div>

          {displayedEstimate && (
            <div className="flex items-center justify-between rounded-xl border border-[#E2E2E2] bg-[#F6F6F6] px-4 py-3 text-[13px] dark:border-[#333333] dark:bg-[#2A2A2A]">
              <span className="flex items-center gap-2 text-[#545454] dark:text-[#AFAFAF]"><Clock className="h-4 w-4" /> Route estimate</span>
              <strong className="tabular-nums text-black dark:text-white">{(displayedEstimate.distanceMeters / 1000).toFixed(1)} km · {Math.max(1, Math.round(displayedEstimate.durationSeconds / 60))} min</strong>
            </div>
          )}

          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E2E2E2] px-4 py-3 dark:border-[#333333]">
            <Label htmlFor="traffic-switch" className="cursor-pointer text-[13px] font-medium normal-case tracking-normal">Use live traffic for route and ETA</Label>
            <Switch id="traffic-switch" checked={trafficRouting} onCheckedChange={setTrafficRouting} aria-label="Use live traffic" />
          </div>
          <div className="rounded-xl border border-[#E2E2E2] p-4 dark:border-[#333333]">
            <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#8A8A8A]">Ride type</p>
            <div className="mt-2.5 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Ride type">
              <button
                type="button"
                role="radio"
                aria-checked={!sharedRide}
                onClick={() => setSharedRide(false)}
                className={cn(
                  'rounded-lg border px-3 py-2.5 text-left transition-colors',
                  !sharedRide
                    ? 'border-transparent bg-primary text-primary-foreground'
                    : 'border-input text-foreground hover:border-ring',
                )}
              >
                <span className="block text-[13px] font-semibold">Normal</span>
                <span className="mt-0.5 block text-[11px] opacity-70">A private ride just for you</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={sharedRide}
                onClick={() => setSharedRide(true)}
                className={cn(
                  'rounded-lg border px-3 py-2.5 text-left transition-colors',
                  sharedRide
                    ? 'border-transparent bg-primary text-primary-foreground'
                    : 'border-input text-foreground hover:border-ring',
                )}
              >
                <span className="block text-[13px] font-semibold">Carpool</span>
                <span className="mt-0.5 block text-[11px] opacity-70">Share with riders going your way</span>
              </button>
            </div>
          </div>

          {/* Ride tiers — price/status first, details second */}
          <div>
            <p className="mb-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#8A8A8A]">Choose a ride</p>
            <div className="flex flex-col gap-2" role="radiogroup" aria-label="Ride options">
              {RIDE_TIERS.map(tier => {
                const active = selected === tier.id
                const TierIcon = tier.Icon
                return (
                  <button
                    key={tier.id}
                    role="radio"
                    aria-checked={active}
                    onClick={() => setSelected(tier.id)}
                    className={cn(
                      'ride-tier flex items-center justify-between gap-3 rounded-xl border p-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black dark:focus-visible:outline-white',
                      active ? 'border-black bg-[#F6F6F6] shadow-[0_2px_8px_rgba(0,0,0,0.08)] dark:border-white dark:bg-[#2A2A2A]' : 'border-[#E2E2E2] bg-white hover:border-[#AFAFAF] dark:border-[#333333] dark:bg-transparent',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-3">
                      <span className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-lg', active ? 'bg-black text-white dark:bg-white dark:text-black' : 'bg-[#F6F6F6] text-[#545454] dark:bg-[#2A2A2A] dark:text-[#AFAFAF]')}>
                        <TierIcon className="h-[18px] w-[18px]" aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[15px] font-semibold leading-tight tracking-[-0.01em]">{tier.name}</span>
                        <span className="mt-0.5 block truncate text-[12px] text-[#6B6B6B] dark:text-[#AFAFAF]">{tier.desc} · {tier.eta} · {tier.seats} seats</span>
                      </span>
                    </span>
                    <span className="shrink-0 text-[15px] font-bold tabular-nums">{tier.price}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <Button className="primary-action uber-cta h-[52px] w-full text-[16px]" onClick={handleBook} disabled={loading || booking || geocoding || mapPick?.pending || isRideActive} size="lg">
            {geocoding ? <><Loader2 className="h-4 w-4 animate-spin" /> Finding locations…</>
              : booking ? <><Loader2 className="h-4 w-4 animate-spin" /> Booking…</>
                : isRideActive ? 'Ride in progress'
                  : <>Request ride</>}
          </Button>

          {/* Recent */}
          <div>
            <div className="mb-2.5 flex items-center justify-between">
              <p className="text-[15px] font-semibold tracking-[-0.01em]">Recent rides</p>
              <Button variant="ghost" size="sm" className="h-8 gap-1 text-[13px] font-medium" onClick={() => setView('trips')}>
                View all <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
            {loading ? <LoadingRows count={3} height="h-[56px]" />
              : trips.length === 0 ? <DashboardEmptyState icon={CircleDot} title="No rides yet" hint="Your recent bookings will appear here once you request your first ride." />
                : <div className="flex flex-col gap-2">{trips.slice(0, 3).map(t => <TripCard key={t.id} trip={t} onClick={() => openTrip(t)} />)}</div>
            }
          </div>
        </div>
      </ScrollArea>
      </div>

      {/* ── Live map: centerpiece, full-bleed ── */}
      <div className="map-surface order-1 relative h-[38dvh] min-h-[280px] w-full shrink-0 overflow-hidden lg:absolute lg:inset-0 lg:order-none lg:h-full lg:rounded-none">
        <div className={cn('absolute inset-0', mapPick && [
          '[&_.maplibregl-canvas-container]:cursor-crosshair [&_.leaflet-container]:cursor-crosshair',
          '[&_.maplibregl-marker]:!pointer-events-none [&_.leaflet-marker-icon]:!pointer-events-none',
        ])}>
          <AppMap
            center={mapCenter}
            zoom={13}
            height="100%"
            pickup={mapPickup}
            destination={mapDestination}
            routeGeometry={displayedGeometry}
            vehicles={activeRide ? (isRideActive && trackedMapVehicle ? [trackedMapVehicle] : []) : vehicles.filter(v => v.status !== 'offline')}
            vehicleAnimation={fallbackVehicleAnimation}
            ambientFleet={ambientHomeFleet}
            vehicleMotion={ROUTED_TRACKING && isRideActive && hasLiveGpsMotion ? 'routed' : 'smooth'}
            followCamera={ridePhase === 'in_transit'}
            pickupPulse={mapPickupPulse}
            onMapClick={mapPick && !mapPick.pending ? chooseLocationOnMap : undefined}
            style={{ borderRadius: 0 }}
          />
        </div>
        {mapPick && (
          <div className="pointer-events-none absolute left-1/2 top-4 z-10 -translate-x-1/2">
            <Badge role="status" className="border-[#E2E2E2] bg-white px-3 py-1.5 text-[13px] font-semibold text-black shadow-[0_8px_24px_rgba(0,0,0,0.12)]">
              {mapPick.pending ? `Looking up the ${mapPick.field}…` : `Tap the map to choose your ${mapPick.field}`}
            </Badge>
          </div>
        )}
        {isRideActive && activeRide && (
          <button
            onClick={() => setView('tracking')}
            className="absolute left-1/2 top-4 z-10 hidden -translate-x-1/2 items-center gap-2.5 rounded-lg border border-[#E2E2E2] bg-white py-2 pl-4 pr-2 text-[13px] font-semibold text-black shadow-[0_8px_24px_rgba(0,0,0,0.12)] transition-colors duration-150 hover:border-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black lg:left-[calc(448px+((100%-448px)/2))] lg:flex"
          >
            <span className="h-2 w-2 animate-pulse rounded-full bg-black" aria-hidden="true" />
            Ride #{activeRide.id} · {rideStageLabel(activeRide)}
            <span className="rounded-md bg-black px-2.5 py-1 text-[12px] font-semibold text-white">Track</span>
          </button>
        )}
        <div className="absolute bottom-4 left-4 z-10 hidden rounded-xl border border-[#E2E2E2] bg-white px-3 py-2.5 shadow-[0_2px_8px_rgba(0,0,0,0.08)] lg:block">
          <MapLegend
            items={[
              { color: '#000000', label: 'Pickup' },
              { color: '#545454', label: 'Drop-off' },
              { color: '#000000', label: 'Vehicle' },
            ]}
          />
        </div>
        {displayedEstimate && (
          <Card className="absolute bottom-4 right-4 z-10 border-[#E2E2E2] bg-white shadow-[0_2px_8px_rgba(0,0,0,0.08)]">
            <CardContent className="mob-data flex items-center gap-2 px-3.5 py-2.5 text-[13px]">
              <Navigation className="h-4 w-4 text-black" />
              <strong className="tabular-nums">{(displayedEstimate.distanceMeters / 1000).toFixed(1)} km</strong>
              <span className="text-[#6B6B6B]">· {Math.max(1, Math.round(displayedEstimate.durationSeconds / 60))} min</span>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  )
}

function TripCard({ trip, onClick }) {
  return (
    <Card
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick?.() } }}
      tabIndex={0}
      role="button"
      className="cursor-pointer shadow-none transition-[border-color,background-color] duration-150 hover:border-[#AFAFAF] hover:bg-[#F6F6F6] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
    >
      <CardContent className="flex items-center justify-between gap-3 p-3.5">
        <div className="min-w-0">
          <p className="truncate text-[14px] font-semibold">→ {trip.destination_label || `${trip.dest_lat?.toFixed(3)}, ${trip.dest_lng?.toFixed(3)}`}</p>
          <p className="mt-0.5 text-[12px] text-[#6B6B6B]">{trip.request_time ? new Date(trip.request_time).toLocaleTimeString() : ''}</p>
        </div>
        <StatusBadge status={trip.status} label={rideStageLabel(trip)} />
      </CardContent>
    </Card>
  )
}

function TripsView({ trips, loading, setView, onOpenTrip, title = 'My Trips' }) {
  return (
    <div className="mx-auto w-full max-w-[720px] space-y-5 p-4 md:p-8">
      <PageHeader
        title={title}
        description={trips.length ? `${trips.length} booking${trips.length === 1 ? '' : 's'}` : 'Your ride history'}
        onBack={() => setView('home')}
        backLabel="Home"
      />
      {loading && <LoadingRows count={4} />}
      {!loading && trips.length === 0 && (
        <DashboardEmptyState
          icon={CircleDot}
          title="No trips yet"
          hint="Book your first ride from Home — it will show up here with live status."
          action={<Button size="sm" onClick={() => setView('home')}>Book a ride</Button>}
        />
      )}
      <div className="flex flex-col gap-2">
        {trips.map(t => (
          <Card
            key={t.id}
            onClick={() => onOpenTrip(t)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenTrip(t) } }}
            tabIndex={0}
            role="button"
            className="cursor-pointer shadow-none transition-[border-color,background-color] duration-150 hover:border-[#AFAFAF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
          >
            <CardContent className="flex items-center justify-between gap-3 p-4">
              <div className="min-w-0">
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[12px] text-[#8A8A8A]">#{t.id}</span>
                  <StatusBadge status={t.status} label={rideStageLabel(t)} />
                </div>
                <p className="truncate text-[14px] font-semibold tracking-[-0.01em]">
                  {t.pickup_label || 'Pickup'} <ArrowRight className="mx-1 inline h-4 w-4 text-[#8A8A8A]" />
                  {t.destination_label || 'Destination'}
                </p>
                <p className="mt-1 truncate text-[12px] text-[#6B6B6B]">{t.ride_option_name || 'Standard'} · {t.request_time ? new Date(t.request_time).toLocaleString() : ''}</p>
              </div>
              <ChevronRight className="h-[18px] w-[18px] shrink-0 text-[#8A8A8A]" aria-hidden="true" />
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  )
}

function TripDetail({ ride, vehicle, onCancel, onBack }) {
  const canCancel = ['pending', 'clustered'].includes(ride.status)
  return (
    <div className="mx-auto w-full max-w-[580px] space-y-5 p-4 md:p-8">
      <PageHeader title={`Ride #${ride.id}`} description={ride.request_time ? new Date(ride.request_time).toLocaleString() : undefined} onBack={onBack} backLabel="Back" actions={<StatusBadge status={ride.status} label={rideStageLabel(ride)} />} />
      <Card className="shadow-none">
        <CardContent className="flex flex-col gap-2 p-5">
          <InfoCard label="From" value={ride.pickup_label || `${ride.pickup_lat}, ${ride.pickup_lng}`} />
          <InfoCard label="To" value={ride.destination_label || `${ride.dest_lat}, ${ride.dest_lng}`} />
          <InfoCard label="Ride tier" value={ride.ride_option_name || 'Standard'} />
          <InfoCard label="Ride type" value={ride.is_shared === false ? 'Private ride' : 'Carpool'} />
          {ride.ride_option_price && <InfoCard label="Fare" value={ride.ride_option_price} />}
          {ride.h3_index && <InfoCard label="H3 cell" value={ride.h3_index} mono />}
          {ride.request_time && <InfoCard label="Requested" value={new Date(ride.request_time).toLocaleString()} />}
        </CardContent>
      </Card>

      {vehicle && (
        <Card className="border-black shadow-none dark:border-white">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-[15px]"><CarFront className="h-[18px] w-[18px]" /> Assigned vehicle</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-x-8 gap-y-3 pb-5">
            <div><p className="text-[12px] text-[#6B6B6B]">Plate</p><p className="font-mono text-[14px] font-semibold">{vehicle.license_plate}</p></div>
            <div><p className="text-[12px] text-[#6B6B6B]">Status</p><p className="text-[14px] font-semibold capitalize">{vehicle.status}</p></div>
            {vehicle.lat && <div><p className="text-[12px] text-[#6B6B6B]">Location</p><p className="font-mono text-[14px] font-semibold">{vehicle.lat.toFixed(4)}, {vehicle.lng.toFixed(4)}</p></div>}
          </CardContent>
        </Card>
      )}
      {ride.status === 'completed' && <RazorpayPayment key={ride.id} rideRequest={ride} rideOptionId={ride.ride_option_id} rideOptionName={ride.ride_option_name || 'ride fare'} />}
      {canCancel && (
        <Button variant="outline" onClick={onCancel} className="h-12 w-full text-[#D93025] hover:text-[#D93025]">
          <X className="h-4 w-4" /> Cancel ride
        </Button>
      )}
    </div>
  )
}

const ROUTED_TRACKING = true

function passengerTrackingVehicle(vehicle, ride, planned) {
  const trackingLeg = passengerRidePhase(ride) === 'in_transit' ? 'drop' : 'pickup'
  return {
    ...vehicle, trackingLeg, trackingSnap: planned,
    trackingKey: `${ride?.id}:${vehicle.assigned_route_id}:${trackingLeg}:${planned}`,
  }
}

function CarpoolPickupInstructions({ phase, walkMeters, onConfirm }) {
  const canConfirm = phase === 'on_the_way' || phase === 'at_pickup'
  let instructions
  if (canConfirm) {
    instructions = walkMeters > 1
      ? `Go to the pickup point on your map, about ${Math.round(walkMeters)} m from the spot you chose.`
      : 'Wait at the pickup point you chose.'
  } else if (phase === 'waiting_to_board') {
    instructions = 'Your driver knows you’re here. Wait at the pickup point until it’s time to board.'
  } else if (phase === 'waiting_to_depart') {
    instructions = 'You’re on board. Your driver will leave when everyone at this pickup point is on board.'
  } else {
    return null
  }

  return (
    <div className="space-y-2 rounded-lg bg-primary/10 px-3 py-2 text-sm">
      <p role="status">{instructions}</p>
      {canConfirm && (
        <Button size="sm" onClick={onConfirm}>
          <CheckCircle2 className="h-3.5 w-3.5" /> I’m at the pickup point
        </Button>
      )}
    </div>
  )
}

function TrackingView({ ride, pickupCoords, pickupWalkMeters, onConfirmPickup, vehicle, routeGeometry, planned, vehicleAnimation = null, hasLiveGpsMotion = false, ambientFleet = null, onBack }) {
  const [follow, setFollow] = useState(false)
  const phase = passengerRidePhase(ride)
  const destCoords = ride ? { lat: ride.dest_lat, lng: ride.dest_lng, label: ride.destination_label } : null
  const displayVehicle = vehicle || null
  const trackingPickupPulse = !!ride && ['pending', 'clustered'].includes(ride.status)
  const vList = displayVehicle?.lat != null ? [passengerTrackingVehicle(displayVehicle, ride, planned)] : []
  const center = displayVehicle?.lat != null ? [displayVehicle.lat, displayVehicle.lng] : ride ? [ride.pickup_lat, ride.pickup_lng] : [12.9784, 77.6408]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2.5 border-b border-[#E2E2E2] bg-white px-4 py-3 md:px-8 dark:border-[#333333] dark:bg-black">
        <Button variant="ghost" size="sm" onClick={onBack} className="gap-1.5">
          <ArrowLeft className="h-4 w-4" /> Back
        </Button>
        <Separator orientation="vertical" className="h-5 bg-[#E2E2E2] dark:bg-[#333333]" />
        <p className="text-[15px] font-semibold tracking-[-0.01em]">Live ride tracking</p>
        {ride && <StatusBadge status={ride.status} label={rideStageLabel(ride)} />}
        {ROUTED_TRACKING && displayVehicle && (
          <>
            <Button variant="outline" size="sm" aria-pressed={follow} onClick={() => setFollow(value => !value)}>
              Follow vehicle
            </Button>
            <span role="status" className="text-sm text-[#6B6B6B] dark:text-[#AFAFAF]">
              {hasLiveGpsMotion ? 'Live GPS' : vehicleAnimation ? 'Simulated vehicle location' : 'Last known vehicle location'}
            </span>
          </>
        )}
        <span className="ml-auto text-[13px] text-[#6B6B6B]">
          {displayVehicle
            ? <Badge variant="secondary" className="gap-1.5 font-mono text-[12px]"><CarFront className="h-3.5 w-3.5" /> {displayVehicle.license_plate}</Badge>
            : ride && 'Awaiting vehicle assignment…'}
        </span>
      </div>
      <CarpoolPickupInstructions phase={phase} walkMeters={pickupWalkMeters} onConfirm={onConfirmPickup} />
      <div className="min-h-0 flex-1 bg-[#EEEEEE] dark:bg-[#111111]">
        {!ride
          ? <div className="mx-auto w-full max-w-[560px] p-4 md:p-8"><DashboardEmptyState icon={Navigation} title="No active ride" hint="Start a booking from Home to track it live here." action={<Button size="sm" onClick={onBack}>Back home</Button>} /></div>
          : <AppMap center={center} zoom={14} height="100%" vehicles={vList} pickup={pickupCoords} destination={destCoords} routeGeometry={routeGeometry} vehicleAnimation={vehicleAnimation} ambientFleet={ambientFleet} pickupPulse={trackingPickupPulse} vehicleMotion={ROUTED_TRACKING && hasLiveGpsMotion ? 'routed' : 'smooth'} followCamera={ROUTED_TRACKING ? follow : phase === 'in_transit'} />
        }
      </div>
    </div>
  )
}

function InfoCard({ label, value, mono = false }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-[#E2E2E2] bg-[#F6F6F6] px-3.5 py-2.5 dark:border-[#333333] dark:bg-[#2A2A2A]">
      <p className="shrink-0 text-[13px] text-[#6B6B6B] dark:text-[#AFAFAF]">{label}</p>
      <p className={cn('min-w-0 truncate text-right text-[14px] font-semibold', mono && 'font-mono tabular-nums')}>{value}</p>
    </div>
  )
}

function MapPickButton({ field, active, disabled, onClick }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-8 text-[12px] font-medium"
      aria-label={active ? `Cancel ${field} map pick` : `Choose ${field} on map`}
      disabled={disabled}
      onClick={() => onClick(field)}
    >
      {active ? 'Cancel map pick' : 'Choose on map'}
    </Button>
  )
}

function SuggestionList({ items, onChoose }) {
  return (
    <Card className="relative z-20 max-h-56 overflow-y-auto rounded-xl border-[#E2E2E2] shadow-[0_8px_24px_rgba(0,0,0,0.12)]" role="listbox" aria-label="Location suggestions">
      {items.map((item, index) => (
        <button
          key={`${item.lat}-${item.lng}-${index}`}
          role="option"
          aria-selected="false"
          onMouseDown={event => event.preventDefault()}
          onClick={() => onChoose(item)}
          className="block w-full border-b border-[#EEEEEE] px-4 py-2.5 text-left transition-colors duration-150 last:border-0 hover:bg-[#F6F6F6] focus-visible:bg-[#F6F6F6] focus-visible:outline-none dark:border-[#333333] dark:hover:bg-[#2A2A2A]"
        >
          <span className="block truncate text-[13px] font-semibold">{item.label.split(',')[0]}</span>
          <span className="mt-0.5 block truncate text-[12px] text-[#6B6B6B]">{item.label}</span>
        </button>
      ))}
    </Card>
  )
}
