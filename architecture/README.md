# Architecture documentation

SmartRoute separates the web/API process from the scheduled dispatch worker.
Both use the same database. The worker evaluates pending requests, forms
compatible carpools, and assigns routes to available drivers; the API handles
booking, driver actions, authentication, maps, and WebSockets.

## Guides

- [System design](system-design.md): components and data flows.
- [Algorithms](algorithms.md): matching, clustering, and route planning.
- [Background jobs](background-jobs.md): schedules, matching constraints, and troubleshooting.
- [Carpool](carpool.md): lifecycle, implemented behavior, and QA history.
- [API reference](api-reference.md): endpoint reference. The running API also
  provides its generated OpenAPI documentation at `/docs`.
- [Database schema](db-schema.md): models and relationships.
- [WebSockets](websockets.md): real-time channels.
- [Payment and concurrency QA](payment-concurrency-qa.md),
  [PostgreSQL concurrency QA](postgres-concurrency-qa.md), and
  [static security audit](static-security-audit.md): historical findings and
  verification evidence, not a guarantee about a later deployment.

## Ride lifecycle

1. A passenger confirms pickup and destination and submits a ride.
2. The worker checks pending requests. Shared rides need two or three
   compatible riders; the configurable dispatch cadence defaults to five
   seconds, but waiting for a match can take longer.
3. Dispatch assigns a route to an eligible online driver. The driver accepts it.
4. For carpools, riders confirm they are at pickup, and the driver confirms
   boarding and departure. Riders at the same pickup board before departure.
5. The driver confirms drop-offs and explicitly completes the carpool run,
   releasing the vehicle.

Live and presentation-demo records are scoped separately. See
[carpool.md](carpool.md) for detour limits and current product boundaries.

Implementation is authoritative when a historical document differs from current
code: see `backend/services/background_jobs.py`, `carpool_matching.py`,
`carpool_lifecycle.py`, and `backend/config.py`.
