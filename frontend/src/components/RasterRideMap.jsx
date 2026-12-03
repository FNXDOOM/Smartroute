import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { animatePassengerFix, smoothHeading, trailFeatures } from '../map/passengerMotion.js'
import { resolveAnimations } from '../map/ambientFleet.js'
import { buildRoute, haversine } from '../map/routeUtils.js'
import { vehicleKind, vehicleSvg, telemetryPath } from './vehicleTracking.js'

const attribution = '&copy; <a href="https://stadiamaps.com/attribution/">Stadia Maps</a> &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'

const AuthTileLayer = L.TileLayer.extend({
  createTile(coords, done) {
    const tile = document.createElement('img')
    tile.alt = ''
    const controller = new AbortController()
    this.tileRequests.set(tile, controller)

    const load = async () => {
      try {
        const token = await this.options.getToken()
        if (controller.signal.aborted) return
        if (!token) throw new Error('Map tile authentication unavailable')
        const response = await fetch(this.getTileUrl(coords), {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        })
        if (!response.ok) throw new Error(`Map tile request failed (${response.status})`)
        const image = await response.blob()
        if (controller.signal.aborted) return
        const url = URL.createObjectURL(image)
        try {
          tile.src = url
          await tile.decode()
        } finally {
          URL.revokeObjectURL(url)
        }
        if (!controller.signal.aborted) done(null, tile)
      } catch (error) {
        if (!controller.signal.aborted) done(error, tile)
      } finally {
        this.tileRequests.delete(tile)
      }
    }

    void load()
    return tile
  },
})

function hasCoordinates(point) {
  return Number.isFinite(point?.lat) && Number.isFinite(point?.lng)
}

function toLatLng([lng, lat]) {
  return [lat, lng]
}

function addPoint(layer, point, label, color = '#171717', radius = 8) {
  if (!hasCoordinates(point)) return
  const marker = L.circleMarker([point.lat, point.lng], { radius, color: '#fff', weight: 2, fillColor: color, fillOpacity: 0.9 })
  if (label) {
    const text = document.createElement('span')
    text.textContent = label
    marker.bindTooltip(text)
  }
  return marker.addTo(layer)
}

function createVehicleMarker(layer, vehicle) {
  const kind = vehicleKind(vehicle)
  const root = document.createElement('div')
  root.setAttribute('role', 'img')
  root.setAttribute('aria-label', `${kind} location`)
  root.style.cssText = 'width:44px;height:58px;display:flex;align-items:center;justify-content:center;'
  const body = document.createElement('div')
  body.style.cssText = 'width:42px;height:58px;transform-origin:center;filter:drop-shadow(0 3px 3px rgba(0,0,0,.35));'
  body.innerHTML = vehicleSvg(kind)
  root.appendChild(body)

  const marker = L.marker([vehicle.lat, vehicle.lng], {
    icon: L.divIcon({ html: root, className: '', iconSize: [44, 58], iconAnchor: [22, 29] }),
    title: vehicle.license_plate || 'Vehicle',
    keyboard: false,
  }).addTo(layer)
  if (vehicle.license_plate) {
    const label = document.createElement('span')
    label.textContent = vehicle.license_plate
    marker.bindTooltip(label)
  }

  let point = [vehicle.lng, vehicle.lat]
  let heading = Number.isFinite(vehicle.bearing) ? vehicle.bearing : 0
  const adapter = {
    getLngLat: () => ({ toArray: () => point }),
    setLngLat: next => {
      point = next
      marker.setLatLng(toLatLng(next))
    },
    getRotation: () => heading,
    setRotation: next => {
      heading = next
      body.style.transform = `rotate(${next}deg)`
    },
  }
  adapter.setRotation(heading)
  return { marker, adapter, kind }
}

function createMotionMapAdapter(layers, mapRef) {
  const routeSource = {
    setData(data) {
      const layer = layers.current?.trail
      if (!layer) return
      const lines = layer.getLayers()
      let count = 0
      for (const item of data.features) {
        const coordinates = item.geometry?.coordinates
        if (item.geometry?.type !== 'LineString' || !Array.isArray(coordinates) || coordinates.length < 2) continue
        const points = coordinates.map(toLatLng)
        const color = item.properties?.tint || '#2563eb'
        const line = lines[count++]
        if (line) line.setLatLngs(points).setStyle({ color })
        else L.polyline(points, { color, weight: 4, opacity: 0.9, interactive: false }).addTo(layer)
      }
      for (const line of lines.slice(count)) layer.removeLayer(line)
    },
  }
  return {
    __trackingRoute: [],
    __followCamera: false,
    __followPaused: false,
    lastCameraMove: -Infinity,
    getSource: name => name === 'route' ? routeSource : null,
    jumpTo({ center }) {
      const now = performance.now()
      if (now - this.lastCameraMove < 50) return
      this.lastCameraMove = now
      mapRef.current?.panTo(toLatLng(center), { animate: false })
    },
  }
}

const EMPTY_ARRAY = []

export default function RasterRideMap({
  apiBaseUrl, getToken, center, zoom, pickup, destination, routeGeometry, waypoints,
  walkingPaths, heatCells, vehicles, vehicleAnimation = null, vehicleAnimations = EMPTY_ARRAY,
  ambientFleet = null, vehicleMotion = 'smooth', followCamera, onMapClick,
}) {
  const container = useRef(null)
  const mapRef = useRef(null)
  const layers = useRef(null)
  const vehicleMarkers = useRef(new Map())
  const motionFrames = useRef(new Map())
  const routeAnimationRef = useRef({ frameId: null, entries: new Map() })
  const wasFollowing = useRef(false)
  const motionMap = useRef(null)
  const followPaused = useRef(false)
  const [centerLat, centerLng] = center
  const ambientIsBool = ambientFleet === true
  const ambientEnabled = ambientIsBool ? true : ambientFleet?.enabled
  const ambientLat = ambientFleet?.center?.[0]
  const ambientLng = ambientFleet?.center?.[1]
  const ambientCount = ambientFleet?.count
  const ambientKind = ambientFleet?.preferredKind
  const ambientVehicles = ambientFleet?.vehicles
  const ambientFill = ambientFleet?.fillToCount
  const ambientPrefix = ambientFleet?.keyPrefix
  const resolvedAnimations = useMemo(() => resolveAnimations({
    vehicleAnimation,
    vehicleAnimations,
    ambientFleet: ambientFleet
      ? (ambientIsBool ? true : {
          enabled: ambientEnabled,
          center: ambientLat != null && ambientLng != null ? [ambientLat, ambientLng] : undefined,
          count: ambientCount,
          preferredKind: ambientKind,
          vehicles: ambientVehicles,
          fillToCount: ambientFill,
          keyPrefix: ambientPrefix,
        })
      : null,
    center: [centerLat, centerLng],
  }), [
    vehicleAnimation,
    vehicleAnimations,
    ambientFleet,
    ambientIsBool,
    ambientEnabled,
    ambientLat,
    ambientLng,
    ambientCount,
    ambientKind,
    ambientVehicles,
    ambientFill,
    ambientPrefix,
    centerLat,
    centerLng,
  ])
  const leader = vehicles.find(hasCoordinates)
  const tracksRoute = (vehicleMotion === 'routed' && !!leader) || resolvedAnimations.some(item => item.drawTrail)
  const [tilesUnavailable, setTilesUnavailable] = useState(false)
  const [showRecenter, setShowRecenter] = useState(false)
  const initialView = useEffectEvent(map => map.setView(center, zoom))
  const pick = useEffectEvent(({ latlng }) => onMapClick?.(latlng.lat, latlng.lng))

  useEffect(() => {
    const map = L.map(container.current, { zoomControl: false, maxZoom: 20 })
    mapRef.current = map
    initialView(map)
    L.control.zoom({ position: 'topright' }).addTo(map)

    const tileUrl = style => `${apiBaseUrl}/maps/stadia/resource/tiles/${style}/{z}/{x}/{y}.png`
    const currentStyle = () => document.documentElement.classList.contains('dark') ? 'alidade_smooth_dark' : 'alidade_smooth'
    let style = currentStyle()
    const tiles = new AuthTileLayer(tileUrl(style), { getToken, attribution, maxZoom: 20 })
    tiles.tileRequests = new Map()
    tiles.on('tileunload', ({ tile }) => tiles.tileRequests.get(tile)?.abort())
    let loaded = false
    tiles.on('loading', () => { loaded = false })
    tiles.on('tileload', () => {
      loaded = true
      setTilesUnavailable(false)
    })
    tiles.on('load', () => setTilesUnavailable(!loaded))
    tiles.addTo(map)

    layers.current = {
      heat: L.layerGroup().addTo(map),
      paths: L.layerGroup().addTo(map),
      stops: L.layerGroup().addTo(map),
      trail: L.layerGroup().addTo(map),
      vehicles: L.layerGroup().addTo(map),
    }
    motionMap.current = createMotionMapAdapter(layers, mapRef)
    map.on('click', pick)
    map.on('dragstart', () => {
      followPaused.current = true
      if (motionMap.current) motionMap.current.__followPaused = true
      setShowRecenter(true)
    })
    const resizeObserver = new ResizeObserver(() => map.invalidateSize({ pan: false }))
    resizeObserver.observe(container.current)
    const themeObserver = new MutationObserver(() => {
      const nextStyle = currentStyle()
      if (nextStyle !== style) {
        style = nextStyle
        tiles.setUrl(tileUrl(style))
      }
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })

    const activeFrames = motionFrames.current
    const activeVehicleMarkers = vehicleMarkers.current
    const activeRouteAnim = routeAnimationRef.current
    return () => {
      resizeObserver.disconnect()
      themeObserver.disconnect()
      tiles.tileRequests.forEach(controller => controller.abort())
      activeFrames.forEach(frameId => cancelAnimationFrame(frameId))
      activeFrames.clear()
      if (activeRouteAnim.frameId != null) cancelAnimationFrame(activeRouteAnim.frameId)
      activeRouteAnim.frameId = null
      activeRouteAnim.entries.clear()
      activeVehicleMarkers.forEach(({ marker }) => marker.remove())
      activeVehicleMarkers.clear()
      map.remove()
      layers.current = null
      mapRef.current = null
      motionMap.current = null
      wasFollowing.current = false
    }
  }, [apiBaseUrl, getToken])

  useEffect(() => {
    if (!followCamera && !tracksRoute) mapRef.current?.panTo([centerLat, centerLng], { animate: false })
  }, [centerLat, centerLng, followCamera, tracksRoute, apiBaseUrl, getToken])

  useEffect(() => {
    if (motionMap.current) motionMap.current.__trackingRoute = routeGeometry
    const group = layers.current?.paths.clearLayers()
    if (!group) return
    walkingPaths.forEach(path => {
      if (path?.geometry?.length > 1) {
        L.polyline(path.geometry.map(toLatLng), { color: '#777', dashArray: '4 5', interactive: false }).addTo(group)
      }
    })
    if (routeGeometry.length > 1 && !tracksRoute) {
      const points = routeGeometry.map(toLatLng)
      L.polyline(points, { color: '#fff', weight: 8, interactive: false }).addTo(group)
      L.polyline(points, { color: '#171717', weight: 4, interactive: false }).addTo(group)
    }
    if (!tracksRoute) layers.current?.trail.clearLayers()
  }, [routeGeometry, walkingPaths, tracksRoute, apiBaseUrl, getToken])

  useEffect(() => {
    if (routeGeometry.length > 1 && !followCamera) {
      mapRef.current?.fitBounds(routeGeometry.map(toLatLng), { padding: [32, 32], maxZoom: 16, animate: false })
    }
  }, [routeGeometry, followCamera, apiBaseUrl, getToken])

  useEffect(() => {
    const group = layers.current?.stops.clearLayers()
    if (!group) return
    waypoints.forEach((point, index) => addPoint(group, point, point.label || `Stop ${point.marker_label || index + 1}`, '#666'))
    addPoint(group, pickup, pickup?.label || 'Pickup')
    addPoint(group, destination, destination?.label || 'Destination', '#444', 10)
  }, [pickup, destination, waypoints, apiBaseUrl, getToken])

  useEffect(() => {
    const group = layers.current?.heat.clearLayers()
    if (!group) return
    const demand = cell => cell.predicted_demand || cell.historical_request_count || 0
    const max = Math.max(1, ...heatCells.map(demand))
    heatCells.forEach(cell => {
      const intensity = demand(cell) / max
      const marker = addPoint(group, { lat: cell.latitude, lng: cell.longitude }, `Demand: ${demand(cell)}`, '#e4771c', 8 + intensity * 12)
      marker?.setStyle({ fillOpacity: 0.2 + intensity * 0.4, stroke: false })
    })
  }, [heatCells, apiBaseUrl, getToken])

  useEffect(() => {
    const map = mapRef.current
    const group = layers.current?.vehicles
    const adapterMap = motionMap.current
    if (!map || !group || !adapterMap) return

    adapterMap.__trackingRoute = routeGeometry
    adapterMap.__followCamera = followCamera
    adapterMap.__followPaused = followPaused.current
    const recenter = followCamera && !wasFollowing.current
    wasFollowing.current = followCamera
    const activeIds = new Set()

    const animatingIds = new Set(resolvedAnimations.map(item => `vehicle-${item.vehicleId}`))

    for (const vehicle of vehicles) {
      if (!hasCoordinates(vehicle)) continue
      const id = `vehicle-${vehicle.id}`
      const target = [vehicle.lng, vehicle.lat]
      activeIds.add(id)
      let entry = vehicleMarkers.current.get(id)
      if (!entry) {
        entry = createVehicleMarker(group, vehicle)
        vehicleMarkers.current.set(id, entry)
      } else if (entry.kind !== vehicleKind(vehicle)) {
        if (motionFrames.current.has(id)) cancelAnimationFrame(motionFrames.current.get(id))
        motionFrames.current.delete(id)
        entry.adapter.trackingMotion = null
        const replacement = createVehicleMarker(group, vehicle)
        entry.marker.remove()
        entry = replacement
        vehicleMarkers.current.set(id, entry)
      }
      if (animatingIds.has(id)) continue

      if (vehicleMotion === 'direct') {
        if (motionFrames.current.has(id)) cancelAnimationFrame(motionFrames.current.get(id))
        motionFrames.current.delete(id)
        entry.adapter.trackingMotion = null
        entry.adapter.setLngLat(target)
        if (Number.isFinite(vehicle.bearing)) entry.adapter.setRotation(vehicle.bearing)
        continue
      }

      const current = entry.adapter.getLngLat().toArray()
      const path = vehicleMotion === 'smooth' ? telemetryPath(current, target, routeGeometry) : undefined
      const sourceTimestamp = vehicle.fixTimestamp ?? vehicle.updated_at ?? vehicle.created_at
      const fixTimestamp = Number.isFinite(sourceTimestamp) ? sourceTimestamp
        : typeof sourceTimestamp === 'string' ? Date.parse(sourceTimestamp) : undefined
      animatePassengerFix(adapterMap, entry.adapter, {
        ...vehicle,
        fixTimestamp,
        trackingKey: vehicle.trackingKey || `${id}:${vehicleMotion}`,
        trackingSnap: vehicleMotion === 'routed' && vehicle.trackingSnap,
        trackingPath: path,
        trackingDrawTrail: vehicleMotion === 'routed',
      }, target, id, motionFrames.current)
    }

    vehicleMarkers.current.forEach((entry, id) => {
      if (activeIds.has(id) || animatingIds.has(id)) return
      if (motionFrames.current.has(id)) cancelAnimationFrame(motionFrames.current.get(id))
      motionFrames.current.delete(id)
      entry.marker.remove()
      vehicleMarkers.current.delete(id)
    })

    const controller = routeAnimationRef.current
    for (const animation of resolvedAnimations) {
      const markerId = `vehicle-${animation.vehicleId}`
      const existing = controller.entries.get(markerId)
      if (existing && animation.key && existing.key === animation.key) {
        existing.loop = Boolean(animation.loop)
        existing.drawTrail = Boolean(animation.drawTrail)
        existing.color = animation.color || '#18181b'
        existing.follow = animation.follow !== false
        continue
      }
      const path = animation.path.filter(point => Array.isArray(point) && point.length >= 2
        && Number.isFinite(point[0]) && Number.isFinite(point[1]))
      if (path.length < 2) continue

      const vehicleInfo = animation.vehicle || {
        id: animation.vehicleId,
        vehicle_type: animation.vehicleType,
        status: 'active',
        lat: path[0][1],
        lng: path[0][0],
      }
      let entry = vehicleMarkers.current.get(markerId)
      const existed = !!entry
      if (!entry) {
        entry = createVehicleMarker(group, { ...vehicleInfo, lat: path[0][1], lng: path[0][0] })
        vehicleMarkers.current.set(markerId, entry)
      }
      if (motionFrames.current.has(markerId)) cancelAnimationFrame(motionFrames.current.get(markerId))
      motionFrames.current.delete(markerId)
      entry.adapter.trackingMotion = null

      const current = entry.adapter.getLngLat().toArray()
      let route = buildRoute(path)
      if (route.coords.length < 2 || route.length <= 0) continue

      let startProgress = Math.max(0, Math.min(1, animation.startProgress || 0))
      if (existed && !animation.loop && !animation.startProgress) {
        const projected = animation.preserveRouteProgress ? route.project(current) : null
        if (projected && projected.offset < 120) {
          startProgress = Math.max(0, Math.min(0.95, projected.distance / route.length))
        } else if (haversine(current, path[0]) > 2) {
          const extended = buildRoute([current, ...path])
          if (extended.coords.length >= 2 && extended.length > 0) route = extended
        }
      }

      const fullDurationMs = Math.max(2500, animation.durationMs || 16000)
      const duration = Math.max(1500, fullDurationMs * (1 - startProgress))
      const now = performance.now()
      const initialSample = route.pointAtDistance(route.length * startProgress)
      entry.adapter.setLngLat(initialSample.position)
      if (initialSample.bearing != null) entry.adapter.setRotation(initialSample.bearing)
      if (animation.drawTrail) {
        adapterMap.getSource('route')?.setData(trailFeatures(route, route.length * startProgress, animation.color || '#18181b'))
      }

      controller.entries.set(markerId, {
        key: animation.key || `${markerId}:${path.length}`,
        route,
        startProgress,
        fullDurationMs,
        duration,
        started: now,
        lastFrame: now,
        loop: Boolean(animation.loop),
        drawTrail: Boolean(animation.drawTrail),
        color: animation.color || '#18181b',
        follow: animation.follow !== false,
        lastTrailAt: now,
        lastTrailSegment: initialSample.segmentIndex,
        finished: false,
      })
    }

    for (const markerId of Array.from(controller.entries.keys())) {
      if (!animatingIds.has(markerId)) controller.entries.delete(markerId)
    }

    const hasActive = Array.from(controller.entries.values()).some(item => !item.finished)
    if (!hasActive && controller.frameId != null) {
      cancelAnimationFrame(controller.frameId)
      controller.frameId = null
    } else if (hasActive && controller.frameId == null) {
      const frame = (now) => {
        controller.frameId = null
        let stillRunning = false
        for (const [markerId, item] of controller.entries) {
          if (item.finished) continue
          const entry = vehicleMarkers.current.get(markerId)
          if (!entry) { item.finished = true; continue }
          const rawDtMs = now - item.lastFrame
          if (rawDtMs > 500) item.started += rawDtMs - 16
          const dt = Math.min(0.1, Math.max(0, rawDtMs / 1000))
          item.lastFrame = now
          const progress = item.startProgress + (1 - item.startProgress) * Math.min(1, (now - item.started) / item.duration)
          const distance = item.route.length * progress
          const sample = item.route.pointAtDistance(distance)
          entry.adapter.setLngLat(sample.position)
          if (sample.bearing != null && dt > 0) {
            entry.adapter.setRotation(smoothHeading(entry.adapter.getRotation(), sample.bearing, dt))
          }
          if (item.drawTrail && (progress >= 1 || sample.segmentIndex !== item.lastTrailSegment || now - item.lastTrailAt >= 100)) {
            adapterMap.getSource('route')?.setData(trailFeatures(item.route, distance, item.color))
            item.lastTrailAt = now
            item.lastTrailSegment = sample.segmentIndex
          }
          if (item.follow && adapterMap.__followCamera && !adapterMap.__followPaused) {
            adapterMap.jumpTo({ center: sample.position })
          }
          if (progress < 1) {
            stillRunning = true
          } else if (item.loop) {
            item.startProgress = 0
            item.duration = item.fullDurationMs
            item.started = now
            stillRunning = true
          } else {
            item.finished = true
          }
        }
        if (stillRunning) controller.frameId = requestAnimationFrame(frame)
      }
      controller.frameId = requestAnimationFrame(frame)
    }

    if ((recenter || (followCamera && vehicleMotion === 'direct')) && !followPaused.current && leader) {
      const entry = vehicleMarkers.current.get(`vehicle-${leader.id}`)
      const point = entry?.adapter.getLngLat().toArray()
      if (point) map.panTo(toLatLng(point), { animate: false })
    }
  }, [vehicles, resolvedAnimations, routeGeometry, vehicleMotion, followCamera, leader, apiBaseUrl, getToken])

  return (
    <>
      <div ref={container} className="absolute inset-0 bg-muted" role="region" aria-label="2D ride map" />
      {showRecenter && followCamera && leader && (
        <button type="button" className="absolute bottom-8 right-3 z-[1000] rounded-full bg-background px-4 py-2 text-sm font-semibold text-foreground shadow"
          onClick={() => {
            followPaused.current = false
            if (motionMap.current) motionMap.current.__followPaused = false
            setShowRecenter(false)
            const point = vehicleMarkers.current.get(`vehicle-${leader.id}`)?.adapter.getLngLat().toArray()
            if (point) mapRef.current?.panTo(toLatLng(point), { animate: false })
          }}>
          Recenter
        </button>
      )}
      {tilesUnavailable && (
        <p role="status" className="pointer-events-none absolute right-3 top-24 z-[1000] max-w-48 rounded-md bg-background p-2 text-sm text-foreground shadow">
          Map tiles are unavailable. Try again in a moment.
        </p>
      )}
    </>
  )
}
