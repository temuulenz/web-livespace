# LiveSpace repository guidance

## Scope and approvals

- Preserve team contributions, existing functionality, the legacy HTTP API, and the static demo. Frontend changes require explicit user approval. This includes HTML, CSS, browser JavaScript, layouts, components, and assets. When approved, preserve the native JavaScript framework, existing frontend conventions, original stylesheets, and build-free frontend.
- Obtain explicit approval before committing, pushing, merging, deploying, or mutating production. Verify the target environment and preserve existing bindings, data, and access controls.

## Architecture and data integrity

- Node uses built-in HTTP and SQLite, serves browser updates over SSE with polling fallback, and uses `ws` for sensor WebSockets. Keep `ws` as the sole npm runtime dependency. Start with [server/app.mjs](server/app.mjs) and the ordered, additive migrations in [server/lib/db.mjs](server/lib/db.mjs).
- Cloudflare uses [the Worker](cloudflare/worker.mjs) and [Wrangler config](wrangler.jsonc). D1 holds authoritative records. `AppBackend` serves application APIs, `SensorGateway` handles device connections, and café-scoped `BrowserRoom` objects serve browser WebSocket snapshots and updates with polling fallback. Keep D1 migrations additive and preserve Durable Object migration history.
- Cloudflare media uses private R2, Images transformations, and D1 references and quota accounting. Preserve existing URLs, visibility checks, and R2 reads during recovery. Keep optional KV paths scoped to their intended data and verify bindings and flags for the target environment. See the [media runbook](docs/R2_MEDIA_RUNBOOK.md) and [deployment guide](docs/CLOUDFLARE_DEPLOYMENT.md).
- Reuse existing devices, café assignments, measurements, sessions, RBAC, and realtime paths. Keep authorization authoritative and separate from shared caches. Do not introduce competing credentials or authoritative latest-state stores. Never expose tokens, hashes, private diagnostics, or private media through public responses or caches.

## Sensor compatibility and privacy

- Preserve the frozen [Android v1 wire contract](docs/SENSOR_PROTOCOL.md) and website history/API compatibility. Recheck device authorization after connection. Preserve JSON whitelists, size and rate limits, numeric and timestamp validation, heartbeat and stale handling, and graceful shutdown. Production requires WSS with normal certificate verification.
- Acknowledge accepted telemetry only after durable commit. Stable device and message IDs must remain idempotent through reconnects, restarts, and retention. Tag simulator and test observations as simulated. Do not infer seats from people counts, convert uncalibrated dBFS to SPL, or accept raw recordings, facial recognition, or identity tracking.
- Store UTC timestamps and use `Asia/Ulaanbaatar` for local-time features. Exclude simulated, stale, and invalid observations from real-world analytics. Do not train on demo forecasts.

## Verification

- Use focused tests during implementation and broader regressions at phase completion when warranted. Run `npm ci` only when installing dependencies or setting up a reproducible environment. Use disposable databases and browser profiles for tests. Keep production data out of test fixtures. Keep the [v1 fixture](tests/fixtures/database-v1.sql) as the pre-Android schema and preserve the original simulation and style fidelity fixtures.
- Use `npm test` for the Node regression suite, `npm run test:sensors` for sensor coverage, and `npm run test:cloudflare` for local Worker integration. Browser checks use `npm run test:browser` or `npm run test:e2e` with `BROWSER_PATH` set to an installed Chromium when needed.

## Documentation maintenance

Documentation maintenance is part of the Definition of Done for every LiveSpace phase. Before declaring a phase complete:

- Use changed files and existing indexes to review only affected docs. Prefer updating existing documents. Avoid repeated repository scans, redundant reports, unnecessary tests, and cosmetic rewrites.
- Align docs with current implementation, API contracts, configuration, and requirements. Update completed and pending statuses, verify affected links and references, and distinguish local from production verification. Record only verified results, including for hardware and forecasting.
- Maintain `docs/README.md` as the documentation index. Keep phase status and implementation history in `docs/`. Consolidate redundant material and archive superseded material while preserving team contributions, unresolved requirements, and historical evidence.
- Include documentation changes and unresolved issues in the phase completion report. Follow existing frontend restrictions and approval gates. Documentation maintenance alone must leave application code and production resources untouched.
