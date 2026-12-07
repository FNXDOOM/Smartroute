# Background jobs

The dedicated `backend/worker.py` process runs the scheduler in
`backend/services/background_jobs.py`. The API does not run scheduled jobs by
default. `ENABLE_BACKGROUND_JOBS_IN_API=true` is an alternative for
single-process development, not something to enable alongside the worker.
Run a single dispatch worker: scheduler tasks are not a distributed lock.

## Schedule

| Task | Default interval | Purpose |
|---|---:|---|
| `auto_dispatch_pipeline` | 5 seconds | Match pending riders, plan routes, and assign eligible vehicles |
| `refresh_demand_snapshots` | 300 seconds | Refresh demand estimates |
| `rebalance_idle_vehicles` | 300 seconds | Generate advisory repositioning suggestions |
| `simulate_ride_dispatch` | 5 seconds | Advance eligible **presentation-demo** private rides |
| `optimize_route_jobs` | 2 seconds | Claim queued asynchronous optimization requests |

Set `AUTO_DISPATCH_INTERVAL_SECONDS` to change the dispatch interval; its minimum
is two seconds. A task runs off the API event loop, uses its own database session,
and waits for the previous run to finish before starting again. The interval
is measured start-to-start and is not a guarantee that a ride will be matched.

## Dispatch and clustering

1. The worker scopes requests to live mode. Demo runs are explicitly scoped
   using `presentation_demo` and a `demo_run_id`.
2. Unmatched shared riders first try to join an eligible unaccepted run. The
   remaining riders are partitioned by pickup H3 cell; neighboring-cell
   clustering and a corridor pass identify candidates.
3. A shared pool requires two or three compatible riders. Each rider's road
   detour must meet the limits in `backend/utils/carpool_policy.py`: at most
   5 km extra **and** 45% over their direct distance. An unmatched rider stays
   pending; there is no automatic timeout or guaranteed match.
4. Clustered rides receive pickup stops. Private rides are not pooled.
5. Dispatch plans routes and assigns vehicles owned by active drivers whose
   last heartbeat is within 90 seconds. The driver must accept the offer.
   Driver and passengers complete the pickup and drop-off workflow separately.

The matching service tries a road-distance matrix, then standard road routes if
the matrix is unavailable. A matrix warning alone does not mean matching
failed. Failed road checks are recorded as routing failures and the affected
pool is retried; unverified road distances are not accepted as matches.

Manual endpoints include `POST /jobs/run/auto-dispatch` for the full pipeline
and `POST /jobs/run/clustering` for clustering only. Live controls require an
admin or active driver; presentation-demo requests have additional ownership
and run-ID checks.

## Diagnose a waiting ride

Use the admin Monitoring page's **Background jobs** section or the authorized
`GET /jobs/runs?limit=100` endpoint. For the scheduled `cluster_pending_rides`
and `auto_dispatch_pipeline` records, inspect:

- `processed_requests` and `clusters_formed`: how many requests were examined
  and whether any pool was made.
- `routing_failures`, `matrix_attempts`, and `route_attempts`: whether road
  checks failed and whether the fallback was used. Attempts may be served from
  cache; they are not necessarily outbound HTTP requests.
- `clustering_duration_ms` and `route_planning_duration_ms`: separate timing
  for matching and route planning, when present.
- `idle_vehicles`, `assigned_rides`, and `unassigned_clustered_rides`: dispatch
  results when that stage ran. Missing fields are not necessarily zero.

If no cluster formed and routing failures are zero, confirm that pending riders'
actual pickup and destination coordinates are compatible; nearby pickup points
alone do not guarantee an acceptable shared road itinerary. If a cluster formed
but no vehicle was assigned, check driver presence, vehicle ownership,
capacity, status, and reservations.

`GET /jobs/status` reads scheduler state in the API process. When the dedicated
worker runs separately, use persisted job history or worker logs to assess it;
the API process's in-memory state does not represent the worker.

## Other jobs and tracking

Demand and rebalancing jobs write snapshots and suggestions; they do not move
vehicles. The optimize-job worker claims queued requests and records their
result or failure in `job_runs`.

The tracking broadcast is a separate API background loop, normally every two
seconds. It sends scoped vehicle updates to connected clients; it is not the
dispatch worker or proof that a vehicle is physically moving.
