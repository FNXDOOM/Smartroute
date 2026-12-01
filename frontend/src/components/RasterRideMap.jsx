import { useEffect, useEffectEvent, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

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

export default function RasterRideMap({
  apiBaseUrl, getToken, center, zoom, pickup, destination, routeGeometry, waypoints,
  walkingPaths, heatCells, vehicles, followCamera, onMapClick,
}) {
  const container = useRef(null)
  const mapRef = useRef(null)
  const layers = useRef(null)
  const followPaused = useRef(false)
  const leader = vehicles.find(hasCoordinates)
  const [tilesUnavailable, setTilesUnavailable] = useState(false)
  const [showRecenter, setShowRecenter] = useState(false)
  const [centerLat, centerLng] = center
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
      vehicles: L.layerGroup().addTo(map),
    }
    map.on('click', pick)
    map.on('dragstart', () => {
      followPaused.current = true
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

    return () => {
      resizeObserver.disconnect()
      themeObserver.disconnect()
      tiles.tileRequests.forEach(controller => controller.abort())
      map.remove()
      layers.current = null
      mapRef.current = null
    }
  }, [apiBaseUrl, getToken])

  useEffect(() => {
    if (!followCamera) mapRef.current?.panTo([centerLat, centerLng], { animate: false })
  }, [centerLat, centerLng, followCamera, apiBaseUrl, getToken])

  useEffect(() => {
    const group = layers.current?.paths.clearLayers()
    if (!group) return
    walkingPaths.forEach(path => {
      if (path?.geometry?.length > 1) {
        L.polyline(path.geometry.map(toLatLng), { color: '#777', dashArray: '4 5', interactive: false }).addTo(group)
      }
    })
    if (routeGeometry.length > 1) {
      const points = routeGeometry.map(toLatLng)
      L.polyline(points, { color: '#fff', weight: 8, interactive: false }).addTo(group)
      L.polyline(points, { color: '#171717', weight: 4, interactive: false }).addTo(group)
    }
  }, [routeGeometry, walkingPaths, apiBaseUrl, getToken])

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
    const group = layers.current?.vehicles.clearLayers()
    if (!group) return
    vehicles.forEach(vehicle => addPoint(group, vehicle, vehicle.license_plate || 'Vehicle', '#2563eb'))
    if (followCamera && !followPaused.current && leader) {
      mapRef.current?.panTo([leader.lat, leader.lng], { animate: false })
    }
  }, [vehicles, followCamera, leader, apiBaseUrl, getToken])

  return (
    <>
      <div ref={container} className="absolute inset-0 bg-muted" role="region" aria-label="2D ride map" />
      {showRecenter && followCamera && leader && (
        <button type="button" className="absolute bottom-8 right-3 z-[1000] rounded-full bg-background px-4 py-2 text-sm font-semibold text-foreground shadow"
          onClick={() => {
            followPaused.current = false
            setShowRecenter(false)
            mapRef.current?.panTo([leader.lat, leader.lng], { animate: false })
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
