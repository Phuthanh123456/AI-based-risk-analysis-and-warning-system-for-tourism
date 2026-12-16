# Free-tier performance and Google sign-in

This change covers six related problems in one PR: bounded caches, optional
Redis, deferred 3D, responsive images, backend startup feedback, and Google
sign-in. Deployment remains Vercel + Render + Neon.

## Cache behavior

Provider and trip caches now use TTL + LRU with hard entry limits and a
2,000,000-byte serialized payload budget per process cache. A single entry must
fit in 512,000 bytes. These limits bound cached payloads, not total Python RSS.
Successful current weather lives for 10 minutes, forecasts/air quality for 30
minutes, geocoding for 24 hours, routes/trips for five minutes and news for 10
minutes. Unavailable air/news entries retain the existing 30-second negative TTL.
Incomplete trip results and failed weather calls are not stored as successes.

Raw weather, forecast, route and news loads coalesce identical requests within
each process. Redis shares completed data across processes; it does not provide
a distributed single-flight lock or a global provider rate limiter.

Trip keys preserve origin coordinates, selected destination coordinates,
purpose, calendar day and news-window settings. Forecast keys include location
and day count. The Redis prefix includes the runtime model artifact's SHA-256.
User-specific history is written separately after assessment/cache lookup.
Auth tokens and verified identities are never stored in these caches.

## Optional Redis deployment

Set `REDIS_URL` privately on the Render backend to a standard `redis://` or
`rediss://` URL. Leave it unset for bounded RAM caches. A REST-only URL is not
supported. Do not expose the Redis URL in frontend `VITE_*` variables.

`CACHE_NAMESPACE` defaults to `vietjourney:v2`; bump it when response semantics
or upstream data contracts change. Remote entries keep their original timestamp
when promoted to RAM, so reads never renew their freshness. Cache keys hash
location/search text; cached payloads can still contain public route coordinates.
Use a Redis service in a nearby region and configure its own memory/eviction
limits. Local cache budgets do not set the Redis server's memory limit.

Redis has 250 ms connect/read timeouts, no automatic retries, and a 30-second
fallback circuit after connection errors. It is optional at startup. Async trip
handlers offload its synchronous I/O and history writes to worker threads.
Missing, invalid or unavailable Redis leaves requests on the RAM/provider path.
`clear()` clears only a process's RAM layer; namespace changes invalidate shared
data without flushing any other application's Redis database.

`GET /api/admin/cache` exposes counts, hit/miss operations, coalesced calls,
evictions and serialized payload sizes to the dedicated admin only. It returns
no cache keys, coordinates, URLs or values. Request counters can exceed HTTP
request counts because a provider load rechecks its cache after joining a flight.

## 3D and images

Mobile, four-core/low-memory devices, reduced-motion and Save-Data visitors start
with photos. Three.js scenery imports only when they open the 360-degree viewer.
Capable desktops initialize it after the page load event and an idle callback.
Mobile releases the renderer on closing the viewer. Low graphics reduces terrain,
vegetation, houses, roads, shadows and rendered FPS; photo fallback remains.

The first landing chapter initially supplies only its hero image. Subsequent
chapters load when entered, with the following chapter prepared ahead. Source
photos/credits remain intact. `TravelImage` supplies fingerprinted WebP sizes,
`srcset`/`sizes`, intrinsic dimensions and lazy loading for other photos. Closed
360-degree dialogs do not eagerly fetch their thumbnails/backgrounds.
Fingerprint URLs receive a one-year immutable cache policy on Vercel/nginx.

Regenerate photo variants with:

```powershell
python -m pip install -r requirements-dev.txt
python travel-ui/scripts/build-responsive-images.py
```

The 480-pixel landing hero is 21,530 bytes versus its 580,254-byte source (96.3%
smaller). This compares one image, not the complete page or production LCP.

## Backend startup and sign-in

API requests share a read-only `/health` probe before sending their actual
request. Probes have a total 70-second deadline, seven-second attempts and a
short delay between attempts. A successful probe is reused for two minutes.
Startup HTML is not accepted as healthy JSON. Concurrent consumers share a probe;
cancelling one does not cancel other consumers. Cancelling the last stops it.

A VI/EN banner explains a slow first connection and offers reconnection on
failure. Reconnection only probes health; it never replays a previous mutation.
Endpoint timeouts start after readiness. Google verification has a 20-second
budget after startup; other API endpoint deadlines remain 45 seconds. A sleeping
host can still take time to start; this change does not make Render always-on.

See GOOGLE_SIGNIN_FIX.md for stable callbacks, visible auth progress, duplicate
prevention, cancellation and HTTP-compliant Google certificate caching.

## Validation and rollout

Run backend tests against a temporary database and fake Redis:

```powershell
python -m pip install -r requirements-dev.txt
python -m pytest -q
cd travel-ui
npm ci
npm test
npm run lint
npm run build
```

The browser fixture check is `node scripts/review-google-login.mjs` against Vite
on port 5190 with `VITE_GOOGLE_CLIENT_ID=local-test`. It uses a separate Chrome
profile, simulated Google/API responses and no production accounts. It covers
pending auth through rerenders/language changes, duplicate callbacks, failures,
retry, cancellation and mobile hero/3D loading.

Deploy the branch through normal review. Redis can be enabled afterwards by
setting its URL; it is not required for a working preview. After deployment,
verify a real Google account, the configured Google origins/client IDs, first
request after Render idle, phone rendering, Redis hit/error metrics and provider
freshness. Unit/browser fixtures do not establish production uptime or p95.

Local validation on 2026-12-16: 237 backend tests passed (one existing test
skipped), 44 frontend tests passed, ESLint and the production build passed, and
all six Chrome fixture scenarios passed, including real low-quality WebGL
rendering/cleanup and the startup banner before credential submission.
