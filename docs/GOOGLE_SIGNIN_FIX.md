# Google sign-in after account selection

Reported symptom: selecting a Google account leaves the login screen waiting,
sometimes without applying the resulting session.

## Changes

- Keep the credential callback active across parent renders and language changes.
  Read the current login/error handlers without reinitializing Google Identity.
- Show verification progress, a slow-response message after eight seconds, and
  a terminal error after 20 seconds of verification once the backend is ready.
  Shared read-only health probes have a separate 70-second startup budget,
  and opening the Google login screen starts a probe while choosing an account.
  Other endpoint deadlines remain unchanged.
- Ignore duplicate credential callbacks while verification is pending. Cancel the
  browser request on unmount. Never automatically retry the login POST, which
  also writes a login event.
- Give the SDK download a real timeout and allow retry after failure.
- Reuse Google certificate responses through CacheControl, following Google's
  HTTP expiry/revalidation headers. HTTP sessions are per thread, and the
  certificate cache is shared. Certificate network requests use a five-second
  timeout instead of google-auth's default 120 seconds.
- Continue verifying every credential's signature, audience, issuer and expiry
  through `verify_oauth2_token`. Tokens, user claims and login responses are not
  cached. Existing verified-email and account-linking restrictions remain.

Google documents the certificate-cache approach:
https://google-auth.readthedocs.io/en/latest/reference/google.oauth2.id_token.html

## Validation

Backend regression tests use simulated certificate HTTP responses and a temporary
SQLite database, with no real Google account or production database:

```powershell
$env:DATABASE_URL = ''
$env:APP_ENV = 'development'
python -m pytest tests/test_auth.py tests/test_release_auth.py tests/test_google_verification.py -q
```

From `travel-ui`, run `npm test`, `npm run lint` and `npm run build`.

For the browser regression check, start a separate local Vite instance with a
fixture client ID (use the actual configured ID for deployment):

```powershell
$env:VITE_GOOGLE_CLIENT_ID = 'local-test'
npm run dev -- --host 127.0.0.1 --port 5190 --strictPort
```

In another terminal in `travel-ui`:

```powershell
node scripts/review-google-login.mjs
```

This check launches headless Chrome in a separate profile and injects Google/API
fixtures. It covers pending sign-in across parent renders and language changes,
duplicate callbacks, visible errors and retry, request expiry, and leaving the
login screen. Set `CHROME_PATH` if Chrome is installed elsewhere.

These checks do not establish the exact cause of the production incident. After
deployment, verify sign-in with a real Google account and inspect the Google auth
request timing. Render cold starts, Neon latency and Google origin/client-ID
configuration still need production verification.

Initial sign-in validation on 2026-12-16: 19 backend tests, 36 frontend tests,
lint, production build and all four auth browser scenarios passed. The combined
performance change adds further cache/startup/image tests; see FREE_TIER_PERFORMANCE.md.
Fetching Google's public
certificates took 0.223 seconds initially and 0.002 seconds with a warm cache on
this machine; these measurements are not end-to-end login latency.
