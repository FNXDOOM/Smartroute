# SmartRoute frontend

The React and Vite application provides passenger booking, driver operations,
and administrative views. It communicates with the FastAPI backend over HTTPS
and authenticated WebSockets.

## Run locally

Use Node.js 20.19+ or 22.12+. From `frontend/`:

```bash
cp .env.example .env
npm ci
npm run dev
```

Set `VITE_CLERK_PUBLISHABLE_KEY` and `VITE_API_BASE_URL` in `.env` first.
The default development URL is `http://localhost:5173`. For backend, worker,
database, and authentication setup, see the [project README](../README.md).

Vite includes `VITE_*` values in the browser bundle. Never put database
credentials, Clerk secret keys, or the Stadia API key in frontend variables.

## Booking and carpool

Passengers can enter pickup and destination using search, or choose either
location on the map. Pickup also supports GPS. A route estimate appears after
both locations are confirmed and refreshes when either changes. During a shared
ride the passenger confirms arrival at the pickup point; the driver confirms
boarding and starts the trip.

The driver accepts the assigned run, manages pickups and drop-offs, and
explicitly completes the run. Riders at the same pickup must be boarded before
departure. The route preview is a simulation, not live GPS telemetry.

`src/components/AppMapLazy.jsx` loads the shared map on demand. `AppMap.jsx`
uses MapLibre when WebGL is available and `RasterRideMap.jsx` provides a 2D
Leaflet fallback. Map resources and geocoding are served through the backend.
See [LIVE_MAP.md](LIVE_MAP.md) for the standalone map demo and tracking notes.

## Useful files

- `src/SwiftApp.jsx`: application shell and role-specific navigation.
- `src/views/PassengerView.jsx`, `DriverView.jsx`, and `AdminView.jsx`: main views.
- `src/services/api.js`: REST methods and WebSocket factories.
- `src/hooks/useWebSocket.js`: connection lifecycle and reconnection.
- `src/map/`: route geometry, vehicle movement, and map helpers.

## Verify changes

```bash
npm run lint
node --test
npm run build
npm run preview
```

`npm run preview` serves the build from `dist/`; it is not a production
deployment. Test authenticated flows with the backend and worker running.

## Troubleshooting

- **Map or location lookup fails:** verify the API URL, backend availability,
  authentication, and the server-side Stadia configuration. Check the browser
  network panel for the failed request.
- **Cannot sign in:** check that the Clerk publishable key and configured app
  origin belong to the same Clerk application.
- **A carpool remains “Finding riders”:** the worker must run and at least two
  compatible riders must be available. See [background jobs](../architecture/background-jobs.md).
- **Port 5173 is occupied:** stop the process using it or start Vite on another
  port with `npm run dev -- --port 5174`.
