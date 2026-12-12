# Security audit — round 2 (application authorization, client, and configuration)

Scope: workspace source only. No live service was contacted and no third-party system was tested. Every finding below is confirmed in source; the two authorization findings are additionally **reproduced by an executable test** (`tests/test_authz_rides_idor.py`), which currently fails against this tree and is the evidence.

Baseline at review time: `357 passed, 5 skipped` (`DATABASE_URL=sqlite:///./.testdb/ci_test.db`). The existing suite does not cover any of the findings below.

This round deliberately targets what `architecture/static-security-audit.md` recorded as remaining coverage: frontend HTML-sink and client-storage behaviour, CI/CD and deployment configuration, and a per-endpoint authorization matrix for ride/demo/dispatch actions. Those four remediated findings (SR-01…SR-04) were re-checked and remain correctly fixed.

## Findings

| ID | Title | Severity | Class | Location | Status |
| --- | --- | --- | --- | --- | --- |
| AR-01 | Any active driver can mutate any other user's ride | High | Broken object-level authorization | `backend/routers/rides.py:775-780` | **Reproduced by failing test** |
| AR-02 | Driver ride listing exposes every user's private rides | Medium | Excessive data exposure | `backend/routers/rides.py:744` | **Reproduced by failing test** |
| AR-03 | Proxy headers ignored in production — global rate-limit bucket, no HSTS | Medium | Misconfiguration / availability | `backend/Dockerfile:36`, `docker-compose.prod.yml:24` | Verified against uvicorn 0.24.0 |
| AR-04 | Production database password is the literal `smartroute` | Medium | Deployed default credential | `docker-compose.prod.yml:35,62,79` | Verified: `deploy.sh` never sets it |
| AR-05 | `LOCAL_JWT_SECRET` has no strength floor | Medium | Weak secret acceptance | `backend/config.py:31` | Verified |
| AR-06 | `/docs`, `/openapi.json`, `/redoc`, `/metrics` reachable in production | Low | Information exposure | `backend/main.py:59,134` | Verified |
| AR-07 | Demo-run delete authorizes per-user but mutates per-run | Low | Scope mismatch (latent) | `backend/routers/rides.py:468-485` | Verified |
| AR-08 | Driver can bind their vehicle to an arbitrary client-supplied `route_id` | Low | Missing input validation | `backend/routers/vehicle.py:120-121` | Verified |
| AR-09 | No CSP in the production frontend; CI/CD hardening gaps | Low | Defense in depth | `frontend/nginx.conf`, `.github/workflows/ci-cd.yml` | Verified |

### AR-01 — Any active driver can mutate any other user's ride (High)

**Flow.** `PATCH /rides/{ride_id}/status` (`rides.py:750`) authorizes a driver by resolving the vehicle that serves the ride:

```python
775  serving_vehicle = _vehicle_serving_ride(db, ride)
776  if serving_vehicle and serving_vehicle.driver_user_id != current_user.id:
777      raise HTTPException(403, "Only the driver assigned to this ride can update its status")
```

`_vehicle_serving_ride` → `route_plan_serving_ride` → `pickup_waypoint_serving_ride`, which returns `None` immediately when the ride has no `virtual_stop_id` (`services/carpool_lifecycle.py:110-111`). A ride created by `POST /rides/request` never sets one (`rides.py:118-146`; the column is nullable, `models/ride_request.py:48`). So for every freshly requested ride the guard is **skipped entirely**, and control falls through to the status ladder, which only requires the target status to be a higher index in `RIDE_STATUSES` (`utils/ride_states.py:20-29`: `pending`0 … `completed`6, `cancelled`7).

**Impact.** Any approved driver account can act on any other user's ride. Two concrete outcomes, both proven by the reproducer:

- **Cancel a stranger's ride.** `{"status":"cancelled"}` on a default `is_shared=true` ride passes the shared-ride guard at `808-816` and the dispatcher guard at `817-826` (neither lists `cancelled`), then `detach_ride` runs and the owner is notified of a cancellation they never made.
- **Permanently brick a private ride.** On an `is_shared=false` ride (client-selectable, `schemas/ride_request.py:17`), `{"status":"in_progress"}` also passes — the `virtual_stop_id` term in the condition at `827` short-circuits. The owner is then stuck: `DELETE /rides/{ride_id}` refuses `in_progress`/`completed` (`927-931`) and the owner's own `PATCH` refuses `in_progress → cancelled` (`789-793`). The attacker can then set `completed`, which is terminal and blocks every future rewrite (`803`). Marking `completed` also unlocks the payment gate (`payments.py:120-121` requires `status == "completed"`), so the owner's app offers to charge them for a trip that never happened.

**Evidence.** `tests/test_authz_rides_idor.py::test_unrelated_driver_cannot_cancel_another_users_ride` and `::test_unrelated_driver_cannot_brick_another_users_private_ride` both fail with `DID NOT RAISE HTTPException` — the unrelated driver's mutation succeeded.

**Fix.** Cancellation has no manual-dispatch meaning, so contain that first without changing product behaviour: require owner-or-admin for `RIDE_CANCELLED`. For the advance path, the correct fix is not to reject unrouted rides (that would break the deliberate "unrouted ride stays manually dispatchable" behaviour documented at `774`) but to make the claim explicit — the real defect is that "the driver serving this ride" is *derived from route geometry* rather than stored. See the architecture note below.

### AR-02 — Driver ride listing exposes every user's private rides (Medium)

**Flow.** `GET /rides/` (`rides.py:705`, driver/admin only) applies this filter for drivers:

```python
744  query = query.filter(RideRequest.is_shared.is_(False) | RideRequest.id.in_(assigned_ids))
```

Shared bookings are correctly narrowed to the driver's own reserved routes (`732-740`). Every `is_shared=False` row is passed through **unscoped** — no `user_id` filter, no status filter, `limit` up to 500 (`706-712`) — and `RideRequestResponse` serialises `user_id`, `pickup_lat/lng`, `dest_lat/lng`, `pickup_label`, `destination_label`.

**Impact.** Any driver can page through other users' private bookings with exact home pickup coordinates and destinations. This also supplies the `ride_id` values that make AR-01 practical. The inversion is visible in the docstring at `723`, which promises the opposite for shared rides.

**Evidence.** `::test_driver_listing_does_not_leak_other_users_private_rides` fails, leaking `user_id=19, pickup=12.9716,77.5946`.

**Fix.** Scope non-shared rows to rides the caller actually serves, mirroring the shared case — ideally the same explicit assignment introduced for AR-01.

### AR-03 — Proxy headers ignored in production (Medium)

`backend/Dockerfile:36`, `docker-compose.yml:51` and `docker-compose.prod.yml:24` all pass:

```
--proxy-headers --forwarded-allow-ips=127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16
```

The installed `uvicorn==0.24.0` (`requirements.txt:4`) does not support CIDR in this option. Verified directly against the installed package:

```python
self.trusted_hosts = {item.strip() for item in trusted_hosts.split(",")}
...
if self.always_trust or client_host in self.trusted_hosts:
```

It is exact-string set membership. Nginx Proxy Manager connects from a Docker bridge address such as `172.18.0.5`, which matches none of those literals, so **proxy headers are never applied**.

**Impact.** Two verified consequences:

1. `request.client.host` is the proxy's address for every client, so `utils/rate_limit.py:139-143` buckets all users under one key. `auth_login` is 15 requests / 300 s (`:52`) and `auth_register` is 5 / hour (`:53`) — **globally, platform-wide**. One attacker (or ordinary load) locks every user out of login for five minutes. This inverts the intent of a per-client limiter.
2. `X-Forwarded-Proto` is ignored, so `scope["scheme"]` stays `http` and `main.py:83-84` never emits `Strict-Transport-Security` in production.

Note the spoofing direction is safe: the API publishes no host port (`docker-compose.prod.yml:38-39` is `expose` only) and the limiter reads the resolved `request.client.host`, never raw `X-Forwarded-For`. This finding is availability plus a missing header, not a bypass.

**Fix.** Pin `uvicorn>=0.31` (adds network support to `--forwarded-allow-ips`), or keep 0.24.0 and set `--forwarded-allow-ips=*`, which is safe here precisely because the API port is unpublished and every request must transit the proxy.

### AR-04 — Production database password is the literal `smartroute` (Medium)

```
docker-compose.prod.yml:79   POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-smartroute}
docker-compose.prod.yml:35,62  DATABASE_URL: postgresql://smartroute:${POSTGRES_PASSWORD:-smartroute}@db:5432/smartroute
```

`deploy/deploy.sh` never sets `POSTGRES_PASSWORD` (no match in the `required` list at `257-266` or `defaults` at `275-290`, and the env file is rendered only from those two dicts), so the fallback is what production actually uses. Not internet-reachable — `db` uses `expose`, not `ports` — but it is reachable from every container on `smartroute-net`, which converts any other container foothold (including Grafana `admin:admin`, `docker-compose.prod.yml:128`, likewise never set) into full database read/write.

**Fix.** Add `POSTGRES_PASSWORD` and `GRAFANA_ADMIN_PASSWORD` to `required` in `deploy/deploy.sh`, and drop both `:-fallback` forms. Rotation of an existing volume needs `ALTER USER`.

### AR-05 — `LOCAL_JWT_SECRET` has no strength floor (Medium)

`config.py:29-35` correctly refuses a missing value or the shipped placeholder, which is strong. It does not check length or entropy, so `LOCAL_JWT_SECRET=x` boots cleanly. Because `create_local_token` signs identity only and **role is read from the database** (`auth_utils.py:162-165`), a guessable HS256 key lets an attacker mint a token for any `user_id` and inherit that account's DB role, including `admin`. Add a minimum-length check next to the existing guard, and mirror it at `deploy/deploy.sh:319`.

### AR-06 — Docs and metrics reachable in production (Low)

`FastAPI(...)` at `main.py:59` sets no `docs_url`/`openapi_url`/`redoc_url`, so `/docs`, `/openapi.json` and `/redoc` are served, handing over the complete route map. `/metrics` (`main.py:134`) is unauthenticated and rate-limit-exempt (`utils/rate_limit.py:67`). The only protection for `/metrics` is a hand-pasted NPM snippet (`deploy/nginx/npm-api-host-advanced.conf:24-28`) that `deploy/README.md:171-174` never mentions, and `deploy/README.md:202` actively tells the operator to verify "api docs" are reachable. Disable the three doc routes when `APP_ENV == "production"` and gate `/metrics` on the caller being on the compose network, or a scrape token.

### AR-07 — Demo-run delete authorizes per-user but mutates per-run (Low)

`reset_demo_run` (`rides.py:468-485`) authorizes by checking the caller owns *any* ride in the run, then calls `_purge_demo_run`, whose deletes filter on `demo_run_id` alone (`376-434`), including releasing the vehicle to `idle`. A caller who injects one ride into another presenter's run via `POST /rides/demo-shared-batch` can then wipe that run. `routers/jobs.py:53-57` solves the same problem correctly, scoping by `demo_run_id AND user_id`. Not remotely exploitable today because `demo_run_id` is a client-generated UUID (`frontend/src/config/demoPresets.js:30`) and no endpoint discloses another user's value — this is latent, and worth fixing before any feature exposes run ids. `_require_demo_allowed` also confines it to non-production for non-admins.

### AR-08 — Driver can bind their vehicle to an arbitrary `route_id` (Low)

`POST /vehicle/assign` writes `vehicle.assigned_route_id = route.route_id` from client input (`vehicle.py:120-121`) without validating that the route exists, is unassigned, or belongs to the caller — the same field that `PATCH /vehicle/{id}` deliberately gates as admin-only (`vehicle.py:215-219`). Supplying a real route belonging to another driver makes the caller a roster member of it via the `rides.py:733-740` join, exposing that route's riders (AR-02's mechanism). Bounded because `route_id` carries a 32-bit random suffix (`services/routing/shared_route_builder.py:490`) and no endpoint leaks another driver's value.

### AR-09 — Hardening gaps (Low)

- **No CSP in production.** `frontend/nginx.conf:22-38` sets `X-Frame-Options`, `Referrer-Policy` and `nosniff`, but no `Content-Security-Policy`; the backend CSP (`main.py:85-94`) is dev-only by design. The frontend's two `setHTML` sites are currently safe *only* because `escapeHtml` is applied at both (`AppMap.jsx:172-174`, used at `587` and `708`). A CSP turns a future regression there from XSS into a broken feature. It is the highest-value low-cost item in this section.
- **CI/CD.** No top-level `permissions:` block, so `GITHUB_TOKEN` inherits the repo default (add `permissions: contents: read`). All 11 `uses:` are mutable semver tags rather than commit SHAs. `ssh-keyscan` before deploy is trust-on-first-use (`ci-cd.yml:215`). `.pre-commit-config.yaml:9` claims "the full-history scan runs in CI" but no gitleaks job exists.
- **`backend/demo_seed/pipeline.py:290-308`** hardcodes `admin1234`/`driver1234`/`passenger1234` with no production guard, unlike `fixtures.py:98-120`. CLI-only reachability, no HTTP route calls it.
- **Token in a URL.** `?token=<JWT>` is accepted for WebSockets as a Flutter fallback (`auth_utils.py:59-62`) — the one place a credential can land in a URL. The dashboard was checked for `?token=` usage and does not use the form (subprotocol only).

## Checked and found sound

Recorded so a future review does not re-litigate these:

- **Auth core.** HS256 pinned for local tokens, RS256 for Clerk with issuer and authorized-party checks; role always from the database, never from claims; email change requires step-up (`auth.py:129-146`); Clerk identities are never auto-linked by unverified email (`auth_utils.py:180-190`).
- **Suspended-driver enforcement.** The `Depends(get_current_driver_user)` vs inline-check split is a real inconsistency, but every inline site in scope pairs with `ensure_active_driver` (`rides.py:773`, `analytics.py:38`, `jobs.py:39`, `predict.py:32`, `route.py:59`), and `tracking.py:139-149` re-authorizes on every push and revokes a demoted admin mid-connection. No suspension bypass was constructible.
- **Mass assignment.** No request schema accepts `role`, `driver_status`, `user_id`, `mode`, `is_demo` or `status` for creation; demo/live scope is a server-side constant per route (`rides.py:138`, `281-291`).
- **Payments.** Amounts computed server-side from the fare table and provider distance (`payments.py:98-139`), ownership enforced with 404 to prevent enumeration, `authorized` no longer treated as captured, webhook verifies the raw body and locks its row. `ride_option_price` is a client-supplied display string that never reaches the amount — checked, not exploitable.
- **Frontend.** No `dangerouslySetInnerHTML`, `eval`, `document.write`, `srcdoc` or `javascript:` anywhere; both DOM sinks are escaped; no token in `localStorage`/`sessionStorage`/IndexedDB; no `postMessage` handlers; no open redirect; no deep-merge sink. The Stadia key is proxied server-side rather than shipped in the bundle, which is better than typical.
- **Secrets.** No `.env` is tracked, and a full-history search for each live credential found zero commits. `.gitignore` and `.dockerignore` both cover `.env`, key material and `.git`. Backend image runs as uid 10001; `alembic.ini` carries no DSN.
- **CORS.** Explicit allow-list, no wildcard, `allow_origin_regex` is `None` under `APP_ENV=production`, and `deploy.sh` rejects localhost or non-HTTPS origins.
- **CI/CD injection.** No `github.event.*` interpolation into `run:` blocks, no `pull_request_target`, no artifact upload, PR jobs get no secrets context.

## Architecture note

The two High/Medium findings share one root cause, which is structural rather than a missed check.

**"The driver serving this ride" is a derived fact, not a stored one.** `_vehicle_serving_ride` walks `virtual_stop_id → RouteWaypointRecord → RoutePlan → Vehicle.driver_user_id`, and returns `None` when any hop is missing. Callers then have to decide what `None` means, and both callers chose *fail-open*: `rides.py:776` skips the guard, `rides.py:744` passes every private ride through. That is the deletion test pointing the wrong way — the shallow helper concentrates the ambiguity instead of resolving it, so each call site re-invents the policy and two of them got it wrong.

The fix that closes both findings at once is a **seam**: give `RideRequest` an explicit assignment (`driver_user_id`, or a `RideAssignment` row written by dispatch *and* by manual driver claim). Then "is this driver serving this ride" is a column comparison, `None` means unassigned rather than unknown, cancellation becomes trivially owner-or-admin, and both the AR-01 advance path and the AR-02 list filter read the same stored truth.

Two smaller instances of the same shape:

- `_require_admin_or_driver` is duplicated five times (`jobs.py:32`, `analytics.py:33`, `predict.py:27`, `route.py:58`, `rides.py:84`) and each copy must remember `ensure_active_driver`. One of them already drifted once — that is exactly what SR-03 was. Collapse to the existing `get_current_driver_user` dependency so the rule has one home and one test surface.
- `apply_ride_scope(query, mode, demo_run_id)` filters mode and run but never `user_id`, which is why AR-07 exists: authorization and mutation scope are decided in different places. A non-admin variant that also binds the owner would make the safe call the easy one.

## Reproducing

```bash
cd /c/Users/gudiy/Music/finalyr_project
DATABASE_URL="sqlite:///./.testdb/ci_test.db" \
  /c/Users/gudiy/AppData/Local/Programs/Python/Python310/python.exe \
  -m pytest tests/test_authz_rides_idor.py -q
```

Three tests; all three fail on this tree, each naming the assertion that a fix must satisfy. The full suite is green (`357 passed, 5 skipped`), so these are additive and currently unguarded.
