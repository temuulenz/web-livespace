# D1 Free tier optimization

Local development report, 2026-11-16. No commits, pushes, deployments, database resets, database replacements, or production SQL were performed. Production was accessed only through read-only query analytics. Existing D1 data and the Android v1 envelope/ACK contract are preserved.

## Confirmed production root causes

`wrangler d1 insights livespace --sort-by reads --time-period 1d --limit 15 --json` returned these totals. This is a rolling analytics window, not a UTC-day billing reconciliation; totals can exceed the daily limit because of window boundaries, other periods, and analytics accounting. Query parameters and credentials were not retrieved.

| Query family | Executions | Average rows read | Total rows read |
| --- | ---: | ---: | ---: |
| Public sensor snapshot through `sensor_latest_readings` | 3,066 | 1,144 | 3,509,945 |
| History default-device selection with expression sorting | 797 | 1,103 | 879,336 |
| Simulated legacy metric lookup | 1,882 | 427 | 803,981 |
| Real legacy metric lookup | 1,838 | 387 | 712,448 |
| Historical aggregation | 564 | 561 | 316,738 |
| Device `MAX(ts)` | 442 | 221 | 98,001 |
| Admin café-filtered measurement list | 78 | 505 | 39,414 |
| Active café catalogue | 1,828 | 16 | 29,581 |
| History readings | 603 | 32 | 19,627 |
| Device-filtered admin measurements | 77 | 164 | 12,684 |
| Telemetry diagnostics update through latest view | 867 | 9 | 7,803 |
| Admin 24-hour measurement count | 18 | 324 | 5,836 |
| Owner café list | 282 | 14 | 3,948 |
| Measurement insert | 858 | 4 | 3,432 |
| Session lookup (older query shape in analytics window) | 1,767 | 1 | 2,736 |

The leading four families alone consumed 5,905,710 reads in that rolling window. Authentication was not the leading cost. Health performs three `LIMIT 1` probes, not full counts. Ingestion's view was a smaller cost than initially suspected: local SQLite pushes the device constraint into that view. The public snapshot did not get equivalent bounded behavior.

`/live` and `/cafes` previously rebuilt each active café with several queries. The window view ranked historical rows before selecting each device's newest row. The legacy lookup walked every Android row when there was no seat, Wi-Fi, or calibrated SPL metric to return. A `LIMIT 30` did not bound rows scanned. Device views added one historical `MAX` query per device. History selected a device with an expression sort, then aggregated a full day every ten seconds per mounted panel.

## Measured local D1 results

`node scripts/d1-read-budget.mjs` creates a temporary, nonpersistent local workerd D1 database, explicitly disables remote bindings, applies migrations, and generates 10,000 synthetic SQL fixture readings at 15-second spacing. These are disposable benchmark fixtures, not production observations. Costs below are D1 `meta.rows_read` / `rows_written`, including index work, rather than returned row counts.

| Operation | Before | After |
| --- | ---: | ---: |
| Old latest view query, 10,000 readings | 40,002 reads | Removed from serving path |
| Direct latest observation lookup | 1 read | 1 read; existing index reused |
| Empty legacy metric lookup | 10,001 reads | 0 reads |
| Complete optimized live summary, before/after partial index | 20,006 reads | 4 reads |
| Old default-device selector over fixture range | 20,002 reads | Replaced with device enumeration + indexed seeks |
| New selector, one reporting device | — | 2 reads |
| Full-day history cold miss, default 100 readings | — | Approximately 11,617 reads |
| Identical shared history cache hit | Full aggregation again | No measurement queries; café/session authorization still executes |
| Telemetry atomic batch | 13 reads, 10 writes | 8 reads, 10 writes |
| Admin unindexed `received_at` count over fixture | 10,000 reads | Still scales with history; deliberately not indexed yet |

The script's `before`/`after` sections mean before/after migration 0006. Both sections execute the current optimized projection implementation. Its `view` and `selector` entries intentionally measure the old SQL for comparison. The original telemetry batch was measured before editing it; its statement costs were `(3 reads,7 writes)`, `(9 reads,1 write)`, `(1 read,2 writes)`. Current costs are `(3,7)`, `(4,1)`, `(1,2)`. Fixture growth and current clock can shift history counts by a few rows. Do not claim that the whole old endpoint was measured as four rows; four rows is the new summary only, excluding the café catalogue query.

EXPLAIN findings:

- Old view: co-routines, historical source-index walk, temporary ORDER BY B-tree, and ranked-subquery scans.
- Latest seek: `SEARCH measurements USING INDEX measurements_sensor_latest (device_id=? AND cafe_id=? AND data_source=?)`; no new index required.
- Legacy query before: `measurements_cafe_ts` plus temporary ordering, scanning missing metrics.
- Legacy query after: `SEARCH measurements USING INDEX measurements_legacy_latest (cafe_id=? AND is_test=?)`; empty partial index needs zero row reads.
- Admin received-time count: `SCAN measurements`. Its production contribution was only 5,836 reads, so an additional write on every telemetry message is not justified by this evidence. Reassess if overview traffic grows.

Migration 0006 adds only a partial legacy-metric index. People/dBFS-only Android rows do not enter it. Calibrated SPL and legacy metric rows do; allow at least one extra row write for those observations. Existing data is neither deleted nor rewritten, but building the index consumes a one-time scan and writes for matching rows. A large existing table may require its own fresh daily budget for index creation.

## Implementation and security

- Snapshot queries enumerate assigned devices and seek one latest observation per device using the existing composite index. They retain source checks, current assignment joins, connection state, and observation-time ordering. Disabled/stale/offline data is not relabelled fresh.
- Device freshness queries include source and use ordered `LIMIT 1`; no historical `MAX` scan.
- Ingestion diagnostics use the same ordered seek inside the existing atomic D1 batch. Observation ordering still wins over arrival ordering, including delayed replay. Receipt insertion and conditional credential/assignment guards are unchanged. ACK remains after durable batch success.
- The existing `AppBackend` Durable Object owns a bounded disposable current-public-state response cache: five-second TTL, shared in-flight refreshes, and at most 256 entries. Thus repeated live requests reuse current sensor projections in the DO; cache misses recover from D1 with bounded latest seeks. This is a derived cache, not another durable latest-state table or credential authority. It is lost on eviction/restart. No additional DO class, database, or paid service is introduced.
- Public projections are built before session lookup and contain no private diagnostics. Public cache keys ignore cookies; only explicitly allowlisted GET paths enter it. Responses retain `Cache-Control: no-store`, so browser/proxy caches do not store private responses. Successful management mutations invalidate public cache state; generation tracking prevents an older in-flight refresh from repopulating that cache.
- Health probes run at most once per 60 seconds while the DO is resident. Health remains a genuine D1/schema check, not a permanent unconditional success.
- History results share ten-minute bounded caches, keyed by café, public/private projection, and sorted query parameters. Authorization, active/public eligibility and ownership are rechecked before every hit. Public and private results never share entries. Failures are evicted. History queries retain the maximum 31-day range, source separation, invalid/stale-at-arrival exclusions, and single-device series semantics. A custom query or cache eviction can still cause a cold aggregation.
- The default selector uses per-device indexed seeks and preserves preference for people samples. If a device has only null people samples, its people lookup may scan that device's selected time range. This is bounded by the requested range, not total lifetime history. No new write-heavy covering index was added without evidence.
- Browser live polling remains ten seconds by default. It already paused on hidden tabs and had idempotent `start()`; added protection prevents overlapping polls, hidden initial/explicit polls, and duplicate channel instances. Route-owned cleanup remains intact.
- History background refresh moves from ten seconds to ten minutes, coalesces requests, and suppresses per-telemetry reloads. Manual interval/source changes remain available; cached results can be ten minutes old.
- Owner/device/detail background dashboard polling moves to 30 seconds. Admin measurements now honor the existing auto-refresh checkbox and its 15-second timer; the competing unconditional five-second measurements timer was removed. Owner/admin loads coalesce in-flight work and back off on 503.
- There is no D1 forecasting endpoint, trained model, or real-data forecasting query in this implementation. The existing frontend day forecast is demonstration behavior. It does not read D1 and was preserved. Historical aggregates remain explicitly historical; no forecast service was invented merely to cache it.

## Daily D1 budget

Free daily ceilings are 5,000,000 rows read and 100,000 rows written; the operating targets are below 2,500,000 and 50,000. Index writes count. Estimates assume 24-hour telemetry, no replay duplication, people/dBFS-only frames, one or three sensors, and the measured ten writes / eight batch reads per accepted message. Each new socket message adds approximately one device read and one receipt lookup; authorization sweeps add about 2,880 device reads/day/sensor. Cold starts and reconnect handshakes are extra.

| Sensors | Cadence | Messages/day | D1 writes/day | Assessment |
| --- | ---: | ---: | ---: | --- |
| 1 | 15 s | 5,760 | 57,600 | Below hard limit, exceeds 50% target |
| 1 | 30 s | 2,880 | 28,800 | Recommended single-sensor budget |
| 3 | 15 s | 17,280 | 172,800 | Exceeds Free hard limit |
| 3 | 30 s | 8,640 | 86,400 | Exceeds 50% target |
| 3 | 60 s | 4,320 | 43,200 | Recommended fleet budget |

With calibrated SPL in every frame, conservatively use eleven writes: 31,680/day for one at 30 seconds, 47,520/day for three at 60 seconds. That last case has little margin for management writes, backlog, or additional index maintenance; 90-second telemetry is safer when backlog is common. Telemetry cadence is configured on the sensor; this work does not silently discard/coalesce accepted history to meet a budget. The current 15-second default remains unchanged pending a deliberate operator cadence choice.

For visitor estimates, assume 16 café catalogue rows (production analytics average), one or three live cafés, and all other cafés in demo mode. Each live cache miss costs approximately `16 + 4 × live_cafes` reads for the catalogue plus live summaries. Ten-second polling makes 8,640 requests/visitor/day. Five-second shared caching caps each public path around 17,280 refreshes/day under staggered demand; synchronized visitors usually cause fewer. `/cafes` and individual detail paths have separate caches and should be counted separately for unusual navigation traffic.

| Sensors/cadence | Continuous visitors | Live HTTP polls/day | Conservative live D1 reads/day | Shared daily history estimates | Approximate total D1 reads/day |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 / 30 s | 10 | 86,400 | 345,600 | 0.84 million | 1.22 million |
| 1 / 30 s | 50 | 432,000 | 345,600 | 0.84 million | 1.23 million |
| 3 / 60 s | 10 | 86,400 | 483,840 | 1.27 million | 1.81 million |
| 3 / 60 s | 50 | 432,000 | 483,840 | 1.27 million | 1.82 million |

History assumes one common public query per live café every ten minutes, limit 50, a day of observations, approximately two scanned rows per observation plus the returned reading rows, and all three cafés opened in the fleet case. That extrapolation comes from the measured 15-second fixture cold cost; it is an estimate, not a measured production load test. Totals include roughly ten ingestion-related reads/message, sweep reads, and public history eligibility checks. They exclude continuous admin measurement browsing, many distinct historical ranges, private history cache variants, startup catalogue/detail traffic, cache eviction, and other applications sharing the account. Fifty distinct ranges or ten-minute DO restarts invalidate the shared-history assumption. Monitor account-wide totals rather than treating these estimates as a guarantee.

**Other Free limits matter.** Fifty visitors polling every ten seconds continuously make 432,000 Worker requests/day, beyond the Workers Free 100,000 request ceiling even though the D1 budget above fits. Ten visitors already leave little room for assets and management requests. For fifty continuous visitors, explicitly set `LS_POLL_INTERVAL_SEC=60` (72,000 live polls/day), budget remaining traffic, and accept up to a minute of recovery latency; visualization animation remains local. At an average two visible hours/day, fifty visitors at ten seconds make 36,000 live polls/day. This change preserves the responsive default instead of claiming fifty visitors can poll every ten seconds for 24 hours on Workers Free. Sub-minute updates for fifty continuous visitors require an additional stream/fan-out design and its own DO duration budget; this report does not claim that work is complete.

When changing sensor cadence, also set `LS_SENSOR_EXPECTED_INTERVAL_SEC` to the actual cadence and choose `LS_SENSOR_STALE_AFTER_SEC` with headroom for sampling plus browser polling, e.g. 90 seconds for 30-second telemetry / 10-second polling, or 150 seconds for 60-second telemetry / 60-second polling. Otherwise slower sensors will correctly look stale. Never extend freshness merely to hide an offline device.

## Quota exhaustion and recovery

D1 quota messages / error 7500 map to HTTP 503 with code `d1_quota_exhausted`, a generic temporary-interruption message, and `Retry-After: 900`. No raw database diagnostics reach the browser. The backend DO suppresses D1 retries for 15 minutes after a detected quota error. Frontend live/history/dashboard pollers also pause for 15 minutes on 503. The API client already avoids retrying HTTP errors; only network failures get its existing one retry.

On sensor storage quota errors, the sensor receives existing v1 `storage_failed`, never an ACK, then close 1013 with a 900-second retry hint. That device DO suppresses further D1 work during its cooldown; alarm failures reschedule instead of looping. The HTTP upgrade receives 503/Retry-After when unavailable. Clients must retain their unchanged durable outbox entries. The Android source is not in this repository: actual client behavior on 1013 / Retry-After remains unverified. Existing client exponential backoff is not automatically changed by a server hint. Gateway admission before the device DO still performs its indexed credential lookup, so clients ignoring backoff can incur rejected handshake attempts. Verify the phone's reconnect policy before unattended quota recovery.

Previously loaded readings remain subject to observation freshness. An initial backend 503 shows a clear bilingual interruption banner and removes bundled demo café records from online display. Existing online outages keep last-known real readings with freshness labels. No simulated readings are substituted for missing real data. Static hosts returning 404 retain their original labelled demo behavior.

## Local validation and deployment procedure

Run local checks with disposable storage/profiles:

```sh
npm ci
npm test
node scripts/d1-read-budget.mjs
npm run cf:write-budget
BROWSER_PATH=/path/to/chromium BROWSER_NO_SANDBOX=1 npm run test:browser
BROWSER_PATH=/path/to/chromium BROWSER_NO_SANDBOX=1 npm run test:e2e
BROWSER_PATH=/path/to/chromium BROWSER_NO_SANDBOX=1 WRANGLER_SEND_METRICS=false npm run test:cloudflare
```

The benchmark asserts the complete optimized live summary stays below 20 reads on its 10,000-row fixture. Unit tests cover hidden/in-flight polling and quota 503 mapping. Local Cloudflare tests cover authentication/authorization, durable ACK, duplicate replay, restart, failure rollback, source privacy, shared public caching, and injected quota storage failure. Final results: `npm ci` succeeded; 91 Node tests, 16 static-browser checks, 13 end-to-end checks, and 22 local Cloudflare checks passed. Both local row-budget scripts completed; the telemetry benchmark confirmed ten writes per uncalibrated message. `git diff --check` passed. The end-to-end history assertion now explicitly uses manual refresh, consistent with the longer background history interval. Production behavior has not been revalidated or deployed.

After quota reset, an operator should:

1. Review the diff and choose the sensor/poll/staleness configuration and expected account traffic. Confirm existing database ID `40e181a5-4058-4f82-bdf2-e26c79392056` and Worker `livespace`; do not create replacement resources. GitHub automatic deployment remains a separate existing integration: keep this work unpushed until rollout is authorized.
2. Obtain an approved backup/export using the existing backup procedure. Do not reset tables, regenerate the v1 fixture, or replay a seed script in production.
3. Estimate migration scan/index-build cost from existing dashboard size/row information. A Free daily quota also applies to index creation. If it cannot fit, stage the additive migration on a later fresh budget; do not circumvent limits with another database or a paid plan.
4. Apply only the additive migration to the existing database with `npx wrangler d1 migrations apply livespace --remote`, then deploy the reviewed Worker with `npx wrangler deploy`. These are instructions only; neither command was run here. If index creation is too large, deploy the bounded latest-query improvements first and defer the partial index, recognizing that legacy lookups remain expensive until it exists.
5. Verify one health call, one catalogue/live request, an authenticated owner/admin path, and one actual sensor accepted/duplicate ACK. Confirm no ACK when storage is deliberately unavailable in a local rehearsal. Verify offline queue replay on the physical device; no hardware validation is claimed here.
6. Use `npx wrangler d1 insights livespace --sort-by reads --time-period 1d --limit 15 --json` and the D1 dashboard after rollout. Compare actual sums and query shapes; cache hits will not show measurement SQL. Check both rows read and written and the Workers/DO budgets. Aim below 2.5 million reads / 50,000 writes across the account with headroom for queued backlog.
7. If a regression appears, stop test traffic and issue a reviewed forward fix. Do not revert Git history, delete existing data, recreate the database, or automatically deploy a recovery Worker.

References: [D1 metrics and row accounting](https://developers.cloudflare.com/d1/observability/metrics-analytics/), [finding expensive queries](https://developers.cloudflare.com/d1/observability/find-expensive-queries/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [Free daily-limit enforcement](https://developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/).

## Phase 14.1 audit and baseline

Baseline on 2026-12-01 from GitHub main `3874d08`. Measurements use disposable local workerd D1 or SQLite. The production figures above are historical. No current production metrics were collected and the audit changed no runtime code, schema, bindings or assets.

### Database and query costs

The ordered local migration set is 0001–0014 and 0017–0020. SQLite listed 49 tables, 98 indexes (including automatic indexes), 54 triggers and one view, including internal schema entries. The sensor path uses per-device/message uniqueness on measurements and a composite device/message primary key on durable receipts. Device/café and media references, quota triggers and application ownership remain authoritative. The existing device/time, café/time and source/time indexes have different leading keys. No redundant index was established. In particular, the device/ID index must be checked against admin paging before considering removal.

| Operation | Local baseline and query plan |
|---|---|
| Accepted WebSocket frame | Two indexed prechecks plus three atomic statements. D1 batch `meta` measured 8 reads and 10 writes (7 measurement, 1 diagnostics, 2 receipt). Budget roughly 10 reads including the authorization and receipt lookups, subject to replay and fixture composition. |
| One real café's optimized live summary | 2 statements, 4 reads on the one-device benchmark. Latest reading seeks `measurements_sensor_latest` (1 read) and absent legacy metrics use `measurements_legacy_latest` (0 reads). |
| One-device history, default 24 h | 4 statements, 11,617 reads cold with 10,000 fixture observations nominally spaced at 15 s. Cache hits still authorize. Recent reports omit raw readings, but cold aggregates still scan eligible history. |
| Admin overview's 24 h count | `SCAN measurements`, 10,001 reads even though only recent matches are counted. Admin overview also makes one latest seek per nonrevoked device. |
| Cold catalogue / owner list | Source-derived query counts for 12 active live cafés with no real readings and no applications, one nonrevoked simulator total. Catalogue 49 statements (one list plus four per café). Owner list 87 (auth and list, seven per café and one device seek). Warm catalogue hits skip those queries. Apps with photos add one statement each. Admin overview uses 8 statements for one device, including session lookup. These are call counts, not measured endpoint row totals. |
| Café/application/history metadata | EXPLAIN shows scans for active cafés, owner cafés, earliest application and status history. First three also sort via a temporary B-tree. Admin café listing uses correlated lookups and one SQL statement, so scans inside it still matter. |
| Hourly owner report selector | A source/time index search in the local plan can walk observations for other cafés while looking for the newest valid sample of a quiet café. Test against multiple cafés before choosing a composite key or revised selection. |
| Historical query shapes | The old window view read 40,006 fixture rows and the old expression-sort device selector read 20,002. These were measured for comparison and are outside the current hot public path. The view still participates in optional Node retention. |

SQLite `dbstat` on 10,000 synthetic observations with 300-byte raw fields and matching receipts counted 8,560,640 bytes of table and index pages (about 856 bytes/frame including about 138 for the receipt and its index). That is about 1.23 MB/day per continuously connected 60-second sensor or 4.93 MB/day at 15 seconds, before other data. Fixture IDs and payload size affect these estimates. D1 telemetry lacks a scheduled retention policy. Node's optional hourly retention defaults off, retains latest rows and legacy HTTP data, and never deletes durable replay receipts. R2 reconciliation is explicitly operated and separate. Analytics prunes short-lived event receipts and clean local counters, with optional rollups in D1.

### Durable Objects, transport and media

- **AppBackend** coordinates API requests in one object. Public list/detail/live responses cache for 5 s (256 entries, concurrent misses coalesced), history retains up to 128 entries for 10 min, and optional profile entries are bounded at 128. Those are entry limits and do not establish heap headroom. Mutation generation checks protect cache correctness. Many cafés produce concurrent D1 fan-out on cold misses. Singleton saturation, cache byte pressure and platform subrequest accounting need measurement.
- **SensorGateway** keeps one hibernation-enabled gateway per device and separate admission and password-verification objects. It checks credentials during upgrade, checks device assignment on message and at a 30 s alarm, and refreshes the central admission lease in that alarm. The application serializes frames per device and commits the measurement, diagnostics and receipt in one D1 batch. ACK follows commit. Replay uses stored hash/time, and a conflicting replay fails. Duplicate ACKs skip the write batch and room notification. A rate-window SQL write and read still occur per frame. Android control pings and reconnection/replay tests exercised the unchanged wire contract.
- **BrowserRoom** keeps one bounded stored snapshot per café, public and private projections, a 600-connection room admission cap, hibernation attachments and automatic ping/pong. Every accepted frame sends a room RPC even when no browsers are present, and active rooms coalesce updates in roughly 500 ms. An alarm rebuilds the projection once, then sends to each browser. Public authorization is shared per café. For private sockets, each delivery rechecks authorization, making the recipient count a read amplifier. Existing 60 s maintenance alarms refresh stale state. Node SSE uses its own bounded subscriber hub and polling fallback. No production connection ceiling was measured.
- **AnalyticsAggregator** is disabled in checked-in production config. When enabled, it stores bounded local receipts and counters, serializes flushes, and uses alarms for bounded D1 rollups/retries. No enabled-load or billing-duration baseline was taken.
- **Menu and media** retain revision-aware bounded menu caching and Cafe publication/authorization gates. R2 conditional matches and validated public edge cache hits avoid object reads. A public miss uses one GET (or HEAD for a HEAD miss); private reads bypass shared cache. Staging uses one PUT and verification HEAD per generated object, commonly two of each for primary plus thumbnail. Images uses bounded upload input, parser backpressure and existing transformation/storage quotas. These are source-derived operation counts. R2 binding calls and Images CPU were outside this run. Preserve D1 publication checks and private URLs. No additional KV benefit demonstrated.

### Ordered optimization candidates

Every phase requires approval to begin. Schema changes, retention policy, production measurements and deployments require separate explicit authorization.

| Phase / priority | Exact location, evidence and minimal proposal | Benefit, regression risk and required tests |
|---|---|---|
| 14.2 / P0 | `cloudflare/telemetry-storage.mjs::commitTelemetry`. Ten writes/frame exhaust the D1 budget before ten 60 s sensors. Attribute each index write, verify which indexes serve real queries, and propose removing only proven overlap. Review operating cadence alongside this. | Lower daily writes. Risk to latest reads, admin paging and durable replay. Repeat EXPLAIN and row budget, accepted/duplicate/conflict, restart and quota-failure/no-ACK tests. Schema or cadence approval needed. |
| 14.3 / P0 | `cloudflare/worker.mjs::handle` catalogue, live and owner views; `cloudflare/views.mjs::ownerView`. 49/87 statements at 12 cafés under the benchmark shape. Batch per-café projections with scoped lookups and preserve ordering. | Fewer D1 calls and lower cold latency. Risk to ownership, live/demo source priority and cache invalidation. Compare 2/12/100-café cold and warm responses, cross-tenant access, and location and media updates. |
| 14.4 / P1 | `cloudflare/worker.mjs::handle` admin overview and `cloudflare/history.mjs::createSensorHistory`. 10,001 scanned reads for the admin count, 11,617 cold history reads. Test a received-time index or bounded exact counter against write cost, then evaluate a selective report lookup on a multi-café fixture. | Bound cold query cost or reduce it demonstrably. Risk of write amplification and changed report semantics. Compare plans/metadata, admin contract and Ulaanbaatar report boundaries, stale and simulated fixtures. Approve any schema change. |
| 14.5 / P1 | `cloudflare/sensors.mjs::alarm` and `reserve`, `cloudflare/browser-rooms.mjs::publish` and `alarm`. 30 s device/alarm coordinator RPC and notification per accepted frame. Measure overlap and reduce unnecessary work while keeping existing authoritative rechecks and hibernation. | Lower RPC/storage/fan-out load. Risk to revocation, lease capacity, stale and reconnect behavior. Test multi-device reconnects, disabled sensors, private-room reauth, polling fallback and durable ACK. Approve any behavior or architecture change independently. |
| 14.6 / P1 | `server/services/sensors.mjs::retain` and D1 measurement/receipt lifecycle. About 856 bytes/frame in the fixture and no scheduled D1 sensor retention. Propose bounded raw-history retention, preserving latest readings and durable receipts. Design exact rollups only after deciding retention needs. | Slower growth, with history loss and cleanup write spikes as risks. Test a disposable upgrade with old receipts, replay after retention, latest and public history. Deletion horizons require approval. |
| 14.7 / P2–P3 | `cloudflare/worker.mjs::AppBackend.fetch`, `shared/business/menu.mjs::publicMenu`, `cloudflare/media.mjs::deliverMedia` and `cloudflare/analytics.mjs::collect`. Measure cache bytes and cold/miss distribution, verify actual R2 operation mix, and evaluate optional storage only on demonstrated need. | Protect resource headroom. Risk of stale data or privacy regression. Assert cache revision, relocation, owner revocation, private media and quota behavior. Any resources or analytics enablement require separate approval. |

### Local API, realtime and browser reference

The fixture applied all migrations, used the 12 café local seed, switched the cafés to live in the disposable database, and assigned one simulated device. Using the test harness's local Wrangler startup and temporary database, sequential loopback HTTP samples included response parsing. The catalogue/menu timings mix cached and cold calls. The owner fixture put all 12 cafés behind one owner to exercise fan-out. Latency includes Workerd, D1, HTTP and the local host, so it does not isolate any one component.

| HTTP API | Samples | p50 / p95 / p99 (ms) |
|---|---:|---|
| Public cafés | 100 | 14.62 / 20.72 / 23.23 |
| Public café menu | 100 | 14.36 / 20.94 / 23.88 |
| Owner cafés | 40 | 143.50 / 226.09 / — |
| Admin overview | 40 | 29.26 / 37.29 / — |

One socket sent 60 simulated Android v1 frames serially while waiting for each ACK. All were accepted at 75.5 frames/s in this short burst, with 12.09/16.76 ms p50/p95 send-to-ACK. The burst fits inside the per-device rate window and is not sustainable throughput (120 frames/minute limit). Three public room sockets each received a 404-byte initial snapshot and two 792-byte update snapshots across the burst. This confirms one refresh can fan out to all three and that the burst was coalesced. At staggered everyday cadences each independently timed refresh can still send one frame per subscriber.

One cold Chromium `/#home` navigation with external HTTPS blocked recorded 276 ms first contentful paint, 695 ms DOMContentLoaded and 698 ms load. Resource Timing recorded 200 entries and 605,472 transferred subresource bytes during a three-second observation window, plus 1,417 navigation bytes. Phase 16 comparisons should match loopback, external blocking, a fresh profile and the observation window. This is a single sample without LCP, CPU or memory profiling.

`npm run cf:write-budget`, `node scripts/d1-read-budget.mjs` and all 34 checks in `npm run test:cloudflare` completed successfully. SQLite schema, EXPLAIN and page-size probes were separate disposable runs. The HTTP probe did not instrument rows read for whole endpoints. Worker/DO CPU, billed duration, live heap, real traffic and R2 request totals remain unmeasured. Historic platform observations above and local timings are separate evidence.

## Phase 14.2 telemetry write attribution

**Result: no safe write reduction demonstrated.** No runtime or schema change was made. The measured baseline remains 10 writes per accepted people/dBFS frame (0% reduction). A calibrated SPL variant measured 11 because it also enters the legacy-metric partial index.

| Accepted-frame step | D1 SQL statements | Reads | Writes | Attribution |
|---|---:|---:|---:|---|
| Assignment authorization and receipt miss | 2 | 1 | 0 | Device by primary key, receipt by device/message |
| Measurement insert | 1 | 3 | 7 | Table row, five indexes, and AUTOINCREMENT sequence maintenance |
| Device update | 1 | 4 | 1 | One device row for receipt-time freshness, online status and diagnostics from the latest observation |
| Receipt insert | 1 | 1 | 2 | Receipt row and composite primary-key index |
| Total | 5 | 9 | 10 | Two prechecks and one atomic batch of three statements |

Counts are local workerd D1 metadata, including index/sequence writes. The earlier 8-read figure described the three-statement batch only. A duplicate uses two indexed reads and no D1 writes, keeps the original acceptance timestamp, and skips both the batch and the room notification. The gateway still checks authorization and maintains its separate Durable Object rate-window read/write on incoming frames. Accepted frames notify the browser room via RPC, which can schedule a later DO alarm and snapshot write. These are separate from D1 accounting. Connection open/close and 30-second lease refresh are lifecycle work.

- `cloudflare/telemetry-storage.mjs::commitTelemetry` writes diagnostics and freshness together. Three simulated inserts with identical diagnostics and distinct 15-second receipt timestamps still wrote one device row each. Updating only when diagnostics differ would lose freshness. Changing just the diagnostic expression while still updating the row would save zero billed writes. Out-of-order frames must not replace diagnostics from the latest observation. No avoidable separate diagnostic write exists.
- `measurements_device` supports the current admin device-filtered ID cursor (verified indexed seek). `measurements_cafe_ts` supports café `MAX(ts)` (verified covering search). `measurements_sensor_latest` serves bounded latest and history queries. `measurements_source_ts` serves the hourly report's source/time selector. `measurements_message` enforces uniqueness and an indexed message lookup. `measurements_legacy_latest` omits normal people/dBFS frames and bounds legacy lookups, including calibrated SPL. The receipt primary key supports replay by device and message. No candidate was shown safe to remove. A possible redesign of index keys or receipt/sequence storage needs an additive or migration-safe proposal, workload-wide read evidence and approval. Do not trade away replay, authorization or cursor semantics.
- The [cadence and capacity table](FREE_TIER_CAPACITY.md#phase-142-reporting-cadence) shows the effect of operating cadence without changing it.

| Local measurement | Phase 14.1 | Phase 14.2 repeat, same code |
|---|---:|---:|
| D1 writes, typical accepted frame | 10 | 10 |
| D1 reads and SQL statements, accepted frame | 8 reads in the batch | 9 reads and 5 statements end to end, including the same 8 batch reads |
| Latest read | 1 indexed row | 1 indexed row |
| Send-to-durable-ACK p50 / p95 | 12.09 / 16.76 ms | 8.69 / 12.89 ms |
| 60-frame sequential burst | 75.5 frames/sec | 108.4 frames/sec |
| Three public browser sockets | Each got an initial snapshot and two updates | Same pattern, 404-byte initial and 792-byte updates per socket |

The loopback timing differences are run-to-run variation without a code change. The burst is within one rate window and does not establish sustained or production throughput. Probes used disposable D1/SQLite and explicitly simulated observations.

Verification completed with the existing workerd write and read budgets, isolated identical-diagnostic and calibrated-SPL probes, SQLite EXPLAIN, the repeated local WebSocket burst, 27 passing checks in `npm run test:sensors`, and all 34 passing checks in a single `npm run test:cloudflare` run. The Cloudflare suite covered durable persistence before ACK, atomic failure and quota handling, replay after restart, authorization changes, diagnostics, real/simulated separation and browser-room updates. No production latency, billing or battery measurements were taken.

## Phase 14.3 catalogue and owner query baseline

D1 catalogue and live polling now use `cloudflare/views.mjs::cafeCatalogue`. Groups of up to five existing indexed café queries share a SQL statement. Each legacy term still has its own `LIMIT 30`. Source fallback is fetched only when no eligible real snapshot or real legacy metric exists. The single-café `liveSummary` also skips that redundant simulated fetch. `cloudflare/worker.mjs::handle` retains the existing active-café and owner filters and the cache behavior.

`ownerCatalogue` in the same views module reads owner-scoped application, photo, device and history groups with up to 50 IDs per statement. A device's existing indexed latest seek supplies both the device status and café snapshot. Application and photo ordering, private photo URLs, and safe field projection remain in place. The Node `server/routes/owner.mjs::ownerCafeView` evaluates each device status once and derives `online` from it.

### Same-fixture loopback comparison

Both runs applied the current migrations to disposable D1. The fixture grew through 2, 12, 25 and 50 cafés, with two devices per café, real and simulated sources, some missing observations, legacy metrics, and an application, photo and history row per café. The same session owned all tested cafés. Each timing group used 12 sequential HTTP samples, including JSON parsing. Cold public samples followed cache invalidation via a local admin update excluded from elapsed time. Warm samples followed a priming read. Owner responses remain uncached. D1 statement/read deltas come from the existing isolate resource counters, excluding the metrics probe's own authorization cost. Response bytes are uncompressed UTF-8 JSON.

| Cafés | Endpoint | SQL statements before → after | D1 rows before → after | HTTP p50/p95 before → after (ms) | Bytes |
|---:|---|---:|---:|---|---:|
| 2 | Public catalogue | 5 → 3 | 29 → 29 | 20.54/43.21 → 15.23/26.12 | 1,858 |
| 12 | Public catalogue | 35 → 9 | 208 → 208 | 52.63/71.93 → 29.56/36.80 | 9,937 |
| 25 | Public catalogue | 71 → 15 | 414 → 414 | 79.92/107.87 → 45.61/69.84 | 20,268 |
| 50 | Public catalogue | 141 → 29 | 829 → 829 | 210.14/340.04 → 80.17/114.96 | 40,488 |
| 2 | Owner catalogue | 18 → 7 | 57 → 57 | 30.51/41.46 → 23.74/30.96 | 3,338 |
| 12 | Owner catalogue | 108 → 10 | 722 → 323 | 99.09/144.80 → 28.13/30.65 | 18,891 |
| 25 | Owner catalogue | 222 → 13 | 2,456 → 653 | 163.89/347.32 → 37.17/73.17 | 38,980 |
| 50 | Owner catalogue | 442 → 20 | 8,661 → 1,303 | 425.10/566.89 → 56.25/84.04 | 78,009 |

At 50 cafés the public path used **79% fewer statements** while reading the same rows. The owner path used **95% fewer statements and 85% fewer rows**. Owner reads fell 55% at 12 cafés and 73% at 25. Response sizes matched before and after. The earlier 14.1 timings mixed hits and misses and used a different fixture, so they are unsuitable for percentage comparison.

Cold `/live` used the same statement/read counts as the catalogue. Its measured p50/p95 for 2, 12, 25 and 50 cafés changed from 20.96/34.83, 45.66/66.83, 87.64/113.60 and 149.02/336.79 ms to 16.35/25.74, 44.66/68.31, 58.56/75.87 and 76.30/119.29 ms. The 12-café p95 varied slightly upward. Response sizes were 1,460, 7,606, 15,415 and 30,785 bytes. Warm catalogue/live/detail used zero SQL statements and zero reads before and after. Warm catalogue p95 was 12.19 ms before and 10.06 ms after at 12 cafés, and 18.07 → 10.01 ms at 50. The 918-byte café detail control stayed at 3 statements and 14 cold reads throughout, with 50-café p50/p95 of 14.09/19.20 → 14.66/22.07 ms. These small local samples do not establish production latency, a high-percentile SLA or isolate heap behavior. No per-request isolate heap figure was available.

SQLite EXPLAIN on the executed query shapes confirmed `devices_cafe`, `measurements_sensor_latest` and primary-key lookups on batched snapshots. Legacy terms keep `measurements_legacy_latest`. Application, status-history and photo lookups still scan their respective tables once per bounded ID group under the current schema. Owner reads and result size therefore still grow with stored metadata and devices. For up to 50 live cafés, public lookups issue at most 41 statements including catalogue selection, even when every café needs simulated fallback. Larger catalogues still grow by chunk. Production subrequest accounting and global-scale metadata scans remain follow-up measurements.

A disposable comparison against the original projection passed deep equality for public and owner results with mixed sources, two real devices, a disabled device, demo mode, stale/missing readings, tied applications and private photo metadata. Sensor persistence, replay and authorization paths were left intact.

Final verification passed 34/34 Cloudflare checks, including the expanded multi-café and multi-device owner test, 29/29 focused Node and local R2 tests, and all 19 existing Chromium E2E checks. `git diff --check` passed. The Phase 14.1 and 14.2 documentation and frontend files were preserved.

## Phase 14.4 admin and history queries

The audit used disposable D1 at 10,000, 100,000, and 500,000 observations. The fixture included 40 reporting cafés, 81 registered devices, one empty café, real and simulated rows, missing people counts, regularly spaced observations, and late arrivals. Historical read requests used fixed 1-hour, 24-hour and 7-day windows ending at Ulaanbaatar midnight, with hourly buckets and the same reading limit before and after. Exact results were compared before and after. Statement and row counts are workerd D1 metadata.

- `cloudflare/worker.mjs::handle` and `cloudflare/views.mjs::adminDeviceCounts` count café totals in one scan and replace one latest-status query per device with an indexed correlated seek inside a single statement. Disabled and disconnected devices do not need a reading seek. The Node admin overview also reads café totals and device counts without duplicate scans. The Super Admin resource endpoint remains protected and its counters remain request-time diagnostics.
- `cloudflare/history.mjs::createSensorHistory` chooses the same device by preferring people readings, then the most recent observation and ID. It combines the two indexed candidates per device into one statement. Cloudflare history keeps device eligibility from the registered café. Node retains its existing historical selector. Both runtimes skip the empty-range aggregate once no device is selected, and reuse the Ulaanbaatar formatter. Explicitly requested device IDs still come back on empty private history responses.
- `shared/hourly-cafe-report.mjs::HOURLY_REPORT_DEVICE` uses the existing café/time index. The selector scans only the café's bounded time range and still considers historically recorded café assignments. Staleness-at-arrival, validity, source and tie-breaking rules are unchanged. Cache keys, TTL, and authorization outside the cache are unchanged.

The admin overview's exact `received_at` count remains a full scan. `ts` is the observation time. Substituting it would change counts for delayed arrivals. Overview data retrieval fell from 87 to 5 SQL statements in the 81-device fixture, excluding the session lookup. Total rows read fell by 118 at every size (10,245 → 10,127, 100,245 → 100,127, and 500,245 → 500,127). Matched payload data was 117 bytes before and after, excluding the fixed configuration wrapper.

The history selector uses `devices_cafe` and `measurements_sensor_latest`, looks up the selected IDs by primary key, and sorts only the per-device winners. This saves query round trips and adds four D1 reads in the populated fixture. Aggregation still traverses the selected device's exact time range on its existing index. Owner report selection now seeks `measurements_cafe_ts`, with a tie sort if needed. In the 500,000-row fixture, its seven-day selection alone read 100 → 6 rows for the populated café and 50,401 → 2 for the empty café.

### Index evaluation, local only

| Temporary index | Read effect at 500,000 rows | Additional measured frame writes | Local DB file growth |
|---|---|---:|---:|
| `(received_at)` | Exact 24-hour count 500,001 → 11,526 reads (97.7% lower). Covering range seek and identical count. | +1 | 16.6 MB |
| Partial `(cafe_id,data_source,ts DESC,id DESC)` for message rows with people | Empty seven-day selector 50,401 → 1 against the original planner. The existing café/time index already brings the same case to 2. | +1 for the typical people frame | 20.3 MB net in this run |

File growth is local D1 metadata, which can be affected by page reuse. Neither candidate was retained or added to migrations. Each candidate raised typical accepted costs from 10 to 11 writes when tested separately. The partial index has little remaining benefit in the measured empty-report case. The timestamp index is a separate approval decision if production overview reads justify its continuous write and storage cost. Prospective exact counters, precomputed rollups or retention would also require approval and backfill/recovery design.

### Result parity, reads and latency

The direct D1 samples below show the history and report data operations only. Each cell reports statements/rows before → after and response bytes. All these reads recorded zero D1 writes. D1 metadata in the warm HTTP case includes session and café access checks.

| Fixture rows | Range | Regular history statements/reads | Bytes | Owner report statements/reads | Bytes |
|---:|---|---:|---:|---:|---:|
| 10,000 | 1 h | 8/35 → 3/39 | 2,591 | 2/112 → 2/18 | 647 |
| 10,000 | 24 h | 8/478 → 3/482 | 39,955 | 2/343 → 2/249 | 7,405 |
| 10,000 | 7 days | 8/478 → 3/482 | 39,955 | 2/343 → 2/249 | 7,405 |
| 100,000 | 1 h | 8/35 → 3/39 | 2,591 | 2/112 → 2/18 | 647 |
| 100,000 | 24 h | 8/534 → 3/538 | 40,954 | 2/380 → 2/286 | 8,404 |
| 100,000 | 7 days | 8/3,075 → 3/3,079 | 89,580 | 2/2,057 → 2/1,963 | 57,030 |
| 500,000 | 1 h | 8/35 → 3/39 | 2,591 | 2/112 → 2/18 | 647 |
| 500,000 | 24 h | 8/534 → 3/538 | 40,954 | 2/380 → 2/286 | 8,404 |
| 500,000 | 7 days | 8/3,075 → 3/3,079 | 89,580 | 2/2,057 → 2/1,963 | 57,030 |

The empty seven-day owner report moved from 2 statements and 50,403 reads to 1 statement and 2 reads on the 100,000- and 500,000-row fixtures. Empty report payload remained 309 bytes. All direct D1 fixture results were deep-equal before and after, including empty results and unchanged aggregation output.

The isolated HTTP comparison used twelve sequential calls per group on a separate 10,000-row fixture with 21 devices. Cold requests used distinct range keys without changing eligible observations. Warm calls reused the cache key and still passed authorization. The p95 is the maximum observed in the small sample.

| HTTP path | Statements before → after | D1 rows before → after | p50/p95 before → after, ms | Bytes |
|---|---:|---:|---:|---:|
| Admin overview | 28 → 6 | 10,029 → 10,028 | 68.54/107.66 → 27.85/42.69 | 247 |
| Cold 24-hour history | 46 → 5 | 20,166 → 20,168 | 123.82/177.79 → 54.75/66.96 | 28,244 |
| Warm 24-hour history | 2 → 2 | 4 → 4 | 20.99/31.28 → 21.12/25.22 | 28,244 |

Local timings include loopback and response parsing, and the system was not load-isolated. Treat the read and statement counts as repeatable cost evidence and the latency as indicative. Per-request isolate heap and production traffic, billing and latency were unavailable.

Final verification passed 35/35 checks in one Cloudflare suite run, 37/37 focused Node checks, and 19/19 browser E2E checks. The existing D1 read-budget benchmark still reports one indexed latest-reading row. The Cloudflare tests verify overview access, owner history cache authorization, durable ACK and failure behavior, replay, and source separation. `git diff --check` passed.

## Phase 14.5 Durable Objects and realtime baseline

Local Workerd comparison used disposable databases and the existing WebSocket harness. The four cases used one isolated simulated camera fleet per case, one staggered 700 ms test sequence and three short bounded bursts. The client cadence in the test is synthetic. Checked-in reporting settings, the Android protocol, the 30-second lease/revalidation alarm, and the 500 ms room coalescing target were unchanged. Instrumentation was added to disposable Worker copies only. Counters describe local operations and not production billing.

| Sensors / browsers / rooms | Accepted | Gateway SQLite statements before → after | Room SQLite reads before → after | Snapshot encodes before → after | Snapshots / frames / bytes, unchanged |
|---|---:|---:|---:|---:|---:|
| 1 / 0 / 1 | 6 | 12 → 6 | 6 → 0 | 0 → 0 | 0 / 0 / 0 |
| 1 / 1 / 1 | 3 | 6 → 3 | 15 → 12 | 3 → 3 | 3 / 3 / 2,367 |
| 5 / 10 / 2 | 30 | 60 → 30 | 38 → 36 | 10 → 2 | 2 / 10 / 7,795 |
| 10 / 50 / 4 | 60 | 120 → 60 | 76 → 72 | 50 → 4 | 4 / 50 / 39,203 |

`cloudflare/sensors.mjs::receive` used one SQLite statement instead of two per incoming frame (50% fewer). Cursor row counts stayed at two reads and one write per frame. `BrowserRoom.publish` skipped all room SQL for the six empty-room telemetry notifications. `BrowserRoom.snapshot` saved one row read per refresh, and `alarm` reused serialized payloads within each visibility scope. At 50 subscribers this reduced encodes from 50 to 4 (92%). Room snapshot writes and alarm writes stayed at 4 and 8 for that case. The staggered one-browser case still delivered all three updates. `publishInventory` similarly reuses one encoded event after the existing authorization checks.

Each accepted frame still enters the sensor object and sends one room RPC after durable persistence (6, 3, 30 and 60 room RPCs respectively). There was no change in D1 counts or payloads. Combined D1 statement/read/write totals, including room refreshes where applicable and excluding metrics probes, were 30/59/60, 33/66/30, 162/341/300 and 324/699/600 respectively in both variants. Duplicate bursts returned the original timestamps with zero D1 writes and zero room RPCs. The benchmark closed and reopened sensors, replayed a receipt after reconnect, and observed zero remaining browser or sensor connections at the end of each case.

| Sensors / browsers | Send-to-durable-ACK p50/p95, ms | Send-to-browser p50/p95, ms |
|---|---:|---:|
| 1 / 0 | 9.62/14.15 → 9.46/13.84 | — → — |
| 1 / 1 | 12.78/14.69 → 12.93/16.31 | 532.10/536.12 → 535.67/538.21 |
| 5 / 10 | 27.95/44.78 → 30.74/34.60 | 389.80/389.97 → 402.74/402.85 |
| 10 / 50 | 53.47/61.45 → 50.86/53.58 | 314.31/315.04 → 318.69/319.53 |

The variants ran on one machine and timing was not load-isolated. Browser latency is measured from the send time of the observation represented by the coalesced update. A later winning frame can therefore arrive less than 500 ms after its own send. Differences across these single local runs do not establish a latency improvement. Neither isolate heap growth nor billed duration was measured. A paused local browser did not block the active peer during the regression; this does not define slow-client queue limits or sustained backpressure capacity.

Gateway admission checks at handshake and assignment rechecks on messages and alarms remain authoritative. The AppBackend singleton still uses count-bounded caches and generation-based invalidation. No storage, notification routing, binding or hibernation architecture change was needed. Idle eligibility is distinct from actual runtime eviction or billable time. See the [realtime architecture](REALTIME_ARCHITECTURE.md#phase-145-realtime-work-reduction).

A separate local warm renewal probe on `SensorGateway.reserve` measured 4 → 3 SQL statements (25%) with the same three reads and one write. Releasing an obsolete connection ID wrote zero rows, and releasing the current connection wrote one in both variants. During the 30-second alarm trial the coordinator's per-instance counters reset, so the warm renewal reduction cannot be extrapolated to every lease tick.

Final verification passed 35/35 Cloudflare checks in one run, 27/27 focused Node sensor checks, and 19/19 Chromium E2E checks. The Cloudflare room check exercised telemetry before any browser connected, a simultaneous sensor connection rejection, independent café rooms, a paused public browser and an active peer, and private revocation during a GPS update. Existing suite cases covered inventory deltas, cache invalidation, durable ACK, quota and atomic failures, replay after restart, source separation and token revocation.

## Phase 14.6 retention and capacity

**Analysis and disposable experiments complete. Implementation awaits separate approval.** Keep the pilot on the existing exact admin count and retain all sensor receipts. No schema-free runtime change demonstrated a safe, material saving. The [capacity model](FREE_TIER_CAPACITY.md#phase-146-fleet-capacity-and-retention) gives the fleet estimates, assumptions and current Free limits.

### Storage and product constraints

| Data | Growth and existing lifecycle |
|---|---|
| Measurements | D1 and Node retain a normalized JSON envelope and indexed observation fields, including diagnostic samples. Legacy HTTP records share the table. Phase 14.1 measured about 718 bytes/frame in the measurement table and indexes for a 300-byte synthetic envelope, excluding the receipt. Calibrated SPL also enters the legacy partial index. D1 has no telemetry retention job. Node's hourly `LS_SENSOR_RETENTION_DAYS` hook defaults to zero and, when enabled, expires WebSocket rows by `received_at` while preserving legacy rows, each device/café/source latest row and receipts. |
| Sensor receipts | About 138 bytes/frame including the composite key index in the same fixture. A receipt stores the device/message key, normalized payload hash and original acceptance time. It is independent of the measurement and has no scheduled expiry. The receipt foreign key cascades on physical device deletion. Normal device revocation is a soft update. Preserve device identity and receipt history during administrative cleanup, restore or reassignment. |
| Device and business history | Last seen, connection state and diagnostics are overwritten on the device row. The historical battery, temperature, charging, inference and uptime samples live in measurements. Café status, access, business/inventory, review/moderation and media records have separate lifecycles. Telemetry retention would leave those records outside its scope. |
| Analytics and notifications | Checked-in optional analytics is disabled. When enabled, the analytics DO flushes revisioned hourly/event and item counts to D1. Its event receipts nominally expire after 48 hours and are drained in batches of 100 on flush. Clean expired counters and old intake records are pruned, with dirty counters retained until flushed. Node prunes its analytics dedup and intake state separately. The persisted hourly aggregates have no scheduled TTL in the inspected paths. Sensor SSE/room RPC notifications and inventory fan-out are transient delivery, with no per-frame notification table. Analytics dedup rules do not apply to sensor receipts. |
| Durable Object SQLite | Each device gateway overwrites one rate-window row. The coordinator updates a lease per connected device and sweeps expired leases or releases them on disconnect. Each café room replaces one snapshot row and stores alarm state. These rows scale with device and room identities and current payload size, while daily writes scale with activity. Idle objects can retain stored state. AppBackend mostly uses bounded memory caches, with small durable epoch/budget keys only on the optional KV path. Analytics storage can grow with event rate, flush delays and distinct keys when enabled. |

The owner contract provides `today`, `yesterday` and `week` in Asia/Ulaanbaatar. The history API exposes raw readings plus 5/15/60-minute aggregates, accepts explicit older dates and limits **each query span** to 31 days. No product-wide maximum age was established. A rolling receipt-time cut changes which observation-time rows can still be queried. A seven-day cut leaves little room around the owner week and removes older historical queries. Thirty days still truncates a full 31-day lookback and earlier requests. Ninety days is a reasonable future review point if the product explicitly accepts older history becoming unavailable. A year preserves more seasonal inputs but costs about four times the raw storage of 90 days. See the [owner API requirements](BACKEND_REQUESTS.md), [sensor contract](SENSOR_PROTOCOL.md) and [retention estimates](FREE_TIER_CAPACITY.md#phase-146-fleet-capacity-and-retention).

Any retention proposal must preserve the current latest and legacy selectors and account for cached results. Exact historical responses rely on raw point timestamps, source, café assignment, device selection, stale-at-arrival filtering and distinct coverage slots. Historical aggregates must preserve those dimensions and match the existing statistics for supported queries, including partial windows. They cannot reproduce raw history or diagnostics once deleted. Existing forecast eligibility also depends on coverage and real observations. Product approval is required before trimming training inputs or changing history responses. Demo and simulated observations remain excluded from real analytics.

### Replay lifetime and cleanup eligibility

- **Stock Android horizon.** Inspected the read-only sibling Android source at `2c5ddda`, including `MainActivity.kt`, `SqliteTelemetryOutbox.kt`, `SensorService.kt` and `SensorWebSocket.kt`. The normal queue limit is 10,000 entries and 24 hours, with UI settings allowing lower limits and a local wall-clock expiry. A full or expired queue can lose samples before delivery. The app enqueues immutable JSON before sending, gates drain on matching `sensor.ready` and device/location scope, and deletes delivered rows on matching ACK. It separately drops expired or overflowed entries and quarantines certain server rejections. The drain favors fresh, higher-priority entries and then newer queued entries, with up to four in flight and at most one send per second. At 15 seconds a full day produces 5,760 entries, and even a healthy reconnect takes about 103 minutes to drain that much backlog while new data arrives. Entries can age out while draining. The queue limits describe the supported stock build, with no hardware soak or end-to-end offline delivery guarantee from this review.
- **Server horizon.** Both runtimes allow first acceptance for a valid observation up to seven days old and up to 60 seconds in the future. They check identity, location, source and normalized payload before the receipt lookup, then apply age validation to a new ID. Identical authorized replays recover the original ACK timestamp even after seven days. Conflicting normalized payloads retain the conflict result. Delayed first uploads append history and update receipt-time last seen. Latest observation and diagnostics are selected by observation time, so older uploads do not move them backward. Delayed rows may appear in raw history while failing stale-at-arrival aggregate eligibility. An exact replay produces no second history row, D1 write or room RPC.
- **Revocation and reassignment.** Disabled or revoked credentials cannot replay. Token rotation invalidates old connections and a valid replacement for the same identity can replay a matching envelope under the current assignment. After a move the server rejects the old café envelope under the new assignment. The Android queue does not send old scope entries under new settings. Reusing the same ID with changed location or effective source yields a conflict when the new envelope passes current authorization. A move back to an earlier scope can make its original receipt relevant again. Keep IDs reserved across assignments and retire devices by soft revocation.
- **Cleanup gate.** There is no established finite sensor-receipt TTL. A receipt removed along with a measurement inside the admission window can allow an exact replay to be accepted again. At minimum, an observation could remain admissible for seven days plus its initial 60-second future tolerance from acceptance under a monotonic trusted server clock. An age cutoff alone cannot preserve old duplicate ACKs, detect a reused ID with a newer timestamp, or protect against clock rollback or partial restoration. Keep the device/message key, payload hash and acceptance timestamp durably available. A future archive or equivalent lossless receipt store must participate in authoritative duplicate/conflict checking before any first write, with fail-closed behavior and a tested consistent backup/restore path. Permanent retirement may warrant a proposal only if identity reuse and renewed authorization are impossible and the contract explicitly settles retired-device ACKs. No current cleanup candidate meets those requirements.
- **Disposable check.** The actual Node service against an isolated SQLite file retained the latest observation and removed selected old raw rows using the existing opt-in policy. Exact replays at two and eight days still returned the original duplicate ACK, and modified envelopes conflicted. Removing the corresponding synthetic receipts caused an in-window duplicate to be accepted and an out-of-window exact replay to lose its ACK. This is a Node source-level probe. D1 ordering was reviewed in code and its Phase 14.5 restart/replay results were reused.

### Exact rolling admin count

The current predicate is strictly `received_at > now - 24h` across all measurement rows, including legacy and simulated rows. It counts receipt times even when an observation arrived late. The numbers below refer to the count component of the admin request. Authorization and other overview reads remain separate.

| Alternative | Count reads per request | Additional writes and storage | Maintenance, correctness and Free Tier trade-off |
|---|---|---|---|
| A. Exact scan | About one read per stored measurement. Phase 14.4 measured 500,001 at 500,000 rows. | 0/frame and no added storage. | Existing semantics and recovery. Ten calls at that size consume about 5 million reads from this count alone. Eight already consume roughly the 4-million planning allocation. Keep low-frequency use and monitor this query. |
| B. Covering `received_at` index | About the number of rows received within the last 24 hours. Phase 14.4 measured 11,526 at 500,000 rows, a 97.7% reduction. | +1/frame, plus index work on legacy inserts/deletes. About 16.6 MB/500,000 rows or 33 bytes/row. | Exact range seek with no second authoritative state. Index build scans and writes existing data. Local 17,280-row build recorded 34,829 reads and 17,281 writes. Plan a quota-safe migration and rollback before rollout. At 80,000 writes/day the frame-only ceiling falls from 8,000 to 7,272 typical frames, or from 7,272 to 6,666 SPL frames. |
| C. Transactional counters or buckets | A materialized scalar reads one row, but a timer-updated scalar cannot be exact at arbitrary cutoffs. Minute/hour buckets plus exact indexed partial-cutoff reads measured 1,444/264. Without the boundary index they read 18,721/17,305 on the small fixture after a late insert. | +1/frame per bucket scheme, or +2 including the boundary index. Global minute/hour bucket tables allocated about 119 KB/4 KB over three days. The index adds about 33 bytes/frame. | Exact hybrid sums all buckets after the cutoff bucket and resolves the partial bucket with raw rows in a single snapshot. Include every legacy and v1 writer, explicit deletion and restore in the same consistency design. Backfill behind a consistent watermark, reconcile counts, and retain a scan fallback. Pruning old buckets adds reads/writes and constrains clock rollback/recovery. The hybrid lowers the frame-only allowance to 6,666 typical or 6,153 SPL frames/day. A point-in-time scalar would require exact timestamp expirations and recovery, with no demonstrated saving. |
| D. Historical rollups | Roughly 24 global hourly rows for the window plus an indexed boundary and any unflushed spans. Daily-only rollups cannot answer an arbitrary rolling 24 hours without reading nearly the full raw window. Exact reads depend on lag. | An asynchronous hourly rollup could add roughly 24 global upserts/day on first finalization and zero directly on ingestion, plus dirty updates, watermark or correction work. Global hourly storage is about 8,760 rows/year. A covering boundary index adds +1/frame and its own storage. Per-café/device/source history rollups multiply keys and storage. | A count rollup must use receipt time and include all writers. Reconcile late commits, unfinished hours, deletions and corrections against authoritative data, with a consistent revision and exact raw fallback. Observation-time owner/forecast rollups serve a different purpose and need late-data correction and versioned coverage. An indexed hourly finalizer reads roughly that hour's arrivals, totaling about one extra read/frame/day across closed hours. An unindexed implementation can scan the entire raw table on every run. Initial backfill reads all retained rows. These async costs are modeled. Defer until history or retention requirements justify it. |
| E. Bounded raw retention | Still a scan, but approximately daily frames × retained days plus pinned latest and exempt legacy rows. At two continuous 60 s sensors and 30 days, about 86,400 telemetry rows/request. | +0 on ingest. At steady state, roughly one row deleted per accepted row, plus selection and any platform-metered index/reclamation work. Raw storage plateaus, receipts keep growing. | Exact for remaining rows if all rows within the receipt-time window are preserved. It cannot preserve deleted historical responses. Purge off-peak in bounded groups and validate dependent reads, latest rows, receipts and rollback. The local row-ID delete of 5,760 synthetic rows read 11,521 and wrote 5,760, and the same exact count then read 11,521. Production cleanup selection and physical space reuse remain unmeasured. Even at one metered write per expired row, the typical/SPL steady frame allowance is at most 7,272/6,666 per day before other work. |

The new count experiment used local Workerd D1 with remote bindings and persistence disabled. It inserted 17,280 synthetic records across three days at 15 seconds, with observation times four minutes earlier than receipt. The exact result was 5,760 with either scan or covering index, reading 17,280 versus 5,760 rows. The index allocated 565,248 bytes. Minute/hour hybrid queries matched the strict cutoff on and between boundaries, and after a delayed insert. Each single-bucket upsert recorded one extra write. An injected duplicate insert rolled back its bucket increment. The bounded deletion removed the oldest day outside the count window. These operations exercised SQL mechanics. A comprehensive production integration would also need all ingestion paths, authorization guards, historical rows, clock/format assumptions, active writes during backfill and quota recovery. None of the experimental schema was retained.

### Decisions and approval gates

1. **v1.0 pilot.** Keep the existing 15-second reporting and expected cadence with 30-second staleness for one continuously reporting device. Count simulator traffic against the same budget. Prefer scheduled reuse of the one telemetry slot for tests. Keep exact admin results, existing realtime/polling and R2 bindings, and the checked-in analytics/KV flags. Use the 400 MB planning threshold and measured account trends to schedule review before the 500 MB D1 ceiling. No observation or receipt deletion is needed for this phase.
2. **Next operational expansion.** Approve the fleet schedule, server cadence/coverage/stale configuration and physical-device validation separately before changing settings. For a small fleet, 60 seconds during verified business hours is the first fixed-cadence option to evaluate, with a matching stale budget and coverage baseline. For 25–100 cafés, keep live sensors limited to a measured subset while benchmarking cold per-request limits and DO admission activity. Expand the full live fleet only with a separately approved capacity plan that covers D1 ingest and receipt growth, connected leases, browser requests and recovery. Lower reporting alone exceeds one or more Free planning allocations under the larger modeled workloads.
3. **Schema and retention proposals.** Approve an additive timestamp-index migration only if admin count reads justify its recurring write/storage tax and a local migration/recovery rehearsal. Approve any counter, rollup, archive or receipt redesign separately with parity, idempotency and backfill tests. Approve a raw data horizon, user-facing history semantics, backup/restore rehearsal, deletion plan and the production execution independently. A 90-day observation-history proposal is the first longer-window candidate to evaluate after measurement. Receipt preservation is mandatory.
4. **Adaptive reporting and infrastructure.** Approve Android and back-end work, any v1 successor semantics, and sensor/realtime test cases separately. An approved scope is also required for any hibernation or routing redesign, paid capacity or provisioning, or frontend work. Explicit approval remains required for commit, push, merge, deployment or production mutation. Verify target bindings and the external GitHub Builds setting before an authorized rollout. The repository workflow is manual verification only and no remote deployment settings were queried or changed in this phase.

Phase 14.6 validation covers calculations, relative links, documentation diff and preservation of the preexisting application changes. No runtime regression suite was needed for this documentation-only phase. Current production storage, billing, CPU, DO duration, cache hit rate, network outage recovery and device battery behavior were outside the local evidence. Phase 14.7 is pending approval.

## Phase 14.7 final infrastructure verification

**Conditional pass.** Local verification passed and production readiness awaits the checklist below. Phase 14 is ready for review against baseline `3874d08`. The consolidation added documentation and corrected a realtime test race. The runtime implementation carried into review from Phases 14.3–14.5 was preserved. Phases 14.1, 14.2 and 14.6 supplied the audit, write attribution, retention experiments and capacity decisions.

### Before and after

| Metric | Before | After | Evidence and scope |
|---|---:|---:|---|
| Public catalogue SQL statements | 141 | 29 | Phase 14.3, 50 cafés, cold, 829 D1 reads in both runs |
| Owner catalogue SQL statements | 442 | 20 | Phase 14.3, 50 cafés |
| Owner catalogue D1 rows read | 8,661 | 1,303 | Same 50-café fixture |
| Owner catalogue loopback p95 | 566.89 ms | 84.04 ms | Same fixture, 12 sequential requests per group |
| Admin overview data SQL statements | 87 | 5 | Phase 14.4, 81 devices, excluding the session lookup |
| Cold history SQL statements | 46 | 5 | Phase 14.4, HTTP 24-hour query, separate 10,000-row fixture, 21 devices |
| Cold history loopback p95 | 177.79 ms | 66.96 ms | Same HTTP fixture, 12 sequential requests per group |
| Empty seven-day owner report D1 rows read | 50,403 | 2 | Phase 14.4, 100,000- and 500,000-observation fixtures |
| Gateway SQLite statements per accepted frame | 2 | 1 | Phase 14.5, rate-window path, same cursor row counts |
| Snapshot encodes with 50 subscribers | 50 | 4 | Phase 14.5, four rooms, 50 delivered frames in both runs |
| Room SQL reads for six telemetry notifications with no subscribers | 6 | 0 | Phase 14.5, one empty room |
| Typical D1 writes per accepted frame | 10 | 10 | Phase 14.2 attribution and fresh budget check below. Calibrated SPL measured 11 previously. |

These are local synthetic results. Earlier large-fixture evidence was reused. The hot paths save SQL statements or serialization work as indicated. The history selector can add a few row reads while using fewer statements. The exact 24-hour receipt-time admin count still scans the measurement table. Per-frame room RPCs, lease timing and fan-out payloads retain their prior costs. Production latency, billing, memory, CPU and sustained fleet capacity remain unmeasured. [Catalogue evidence](#phase-143-catalogue-and-owner-query-baseline) · [Admin and history evidence](#phase-144-admin-and-history-queries) · [Realtime evidence](#phase-145-durable-objects-and-realtime-baseline)

### Final local regression results

| Check | Result |
|---|---|
| `npm test` | 255 passed, zero failures or skips. Includes 16 media checks and the actual local Worker with R2 and Images emulation, plus Node sensor, legacy HTTP, SSE and browser fallback client checks. |
| `npm run test:cloudflare` | 35 passed on the complete rerun, plus local additive migration setup. The first run stopped when the realtime test read a queued pre-edit snapshot. The corrected test kept the five-second delivery window and verifies version order, both public deliveries and private revocation. |
| `npm run test:e2e` | 19 passed on Chromium, zero failures. Includes the scheduled-open regression carried in the original baseline. |
| `node scripts/d1-read-budget.mjs` | Passed. One indexed latest-read row, four live summary reads and zero for the empty legacy lookup. The exact admin count still scans. |
| `npm run cf:write-budget` | Passed. Three samples each wrote 7 measurement/index/sequence rows, 1 device row and 2 receipt/index rows, for 10 writes per accepted frame. |
| Diff and integrity | `git diff --check 3874d08`, file scope, documentation links, runtime diff preservation and Android status checks passed. |

The local media checks cover compatibility of public URLs, cache and private authorization, migration compatibility, and backup/rollback mechanics. Remote Images and R2 rollout checks await separate approval.

### Review scope and integrity

- Catalogue and owner batching retain per-café limits, existing source precedence and owner scoping. The owner projection still hides credentials and internal batching fields. Admin overview retains its receipt-time count and device status semantics. History selection, local-hour aggregation and authorization before cache access were checked, including explicit and empty history, late observations and historical café assignments for hourly reports.
- Sensor gateway rate state still updates before validation and replay lookup follows device authorization. Durable D1 commit precedes accepted ACK. Duplicate ACKs preserve the original timestamp. Empty-room telemetry skips snapshot SQL while metadata edits retain invalidation. Realtime fan-out keeps public and private encodings separate and rechecks every private subscriber. The existing cache TTLs, generation invalidation, and polling/SSE fallback stay in use.
- The 14-file baseline diff contains five Cloudflare modules (`browser-rooms.mjs`, `history.mjs`, `sensors.mjs`, `views.mjs`, `worker.mjs`), three Node backend modules (`server/routes/admin.mjs`, `server/routes/owner.mjs`, `server/services/sensor-history.mjs`), the shared `hourly-cafe-report.mjs`, `tests/cloudflare.mjs`, and four documentation files (`D1_OPTIMIZATION_REPORT.md`, `FREE_TIER_CAPACITY.md`, `REALTIME_ARCHITECTURE.md`, `README.md` under `docs/`). The preexisting runtime diff is preserved byte for byte. The Cloudflare room test still verifies both public deliveries and private revocation, and now follows versioned snapshots through an independent queued refresh. Frontend assets, native JS and styles, GPS projection/seed data including Sunny Day's checked-in data, migrations, build/workflow files and binding/flag configuration match `3874d08`. The Android sibling checkout matches its clean starting state at `2c5ddda`. The baseline contains the inherited team history. There was no change to the branch tip or index during verification.
- The repository workflow is manual verification only. The external GitHub Builds and Cloudflare automatic deployment setting is unverified and remains a rollout gate. Production records, coordinates, access controls and migration state were not queried or changed.

Proposed commit message after approval

```text
perf(infrastructure): batch D1 reads and reduce realtime storage work
```

### Proposed production rollout checklist

1. **Verify release controls and target.** Obtain explicit approval for Git actions, production access, migration and manual deployment. Confirm external automatic builds and deploys are disabled before a push or merge. Record the active version and bindings for the existing Worker `livespace`, its D1 database (`DB`), private Standard R2 bucket (`MEDIA_BUCKET`), `IMAGES`, asset binding and the complete Durable Object migration history and current classes (`BACKEND`, `SENSORS`, `BROWSER_ROOMS`, `ANALYTICS`). Preserve approved flags, R2 mode, registration restrictions and any existing approved KV bindings. Keep template provisioning a separate decision. Verify Sunny Day's stored GPS against the approved record during the authorized readiness check. [Manual rollout and templates](CLOUDFLARE_DEPLOYMENT.md#phase-135-trial-configuration-and-templates)
2. **Verify capacity and backups.** Check current production D1 size and growth, daily quota headroom and existing receipts. Set up storage monitoring and quota alerts before rollout, with an owner, an escalation point below 400 MB and time to reach an approved retention decision. Record the current Worker version and code/binding rollback target. Prepare a restricted D1 export, record the recovery point, retain receipt/device/measurement consistency, and verify that the R2 reference manifest and stored variants match the backup. Rehearse recovery in isolated storage and retain an R2-capable Worker version. [Pilot release conditions](FREE_TIER_CAPACITY.md#phase-147-pilot-release-conditions) · [R2 recovery](R2_MEDIA_RUNBOOK.md#rollback)
3. **Reconcile Phase 13.5.** Check the actual production migration ledger and schema. The pending Phase 13.5 item to verify is `0020_historical_gallery_schema.sql`. Check the history of renamed `0015_r2_media.sql` / `0017_r2_media.sql` and historical `0016_cafe_photos.sql` before running anything. Stop on unexpected pending entries or schema differences. Apply only separately authorized additive pending migrations under the Phase 13.5 runbook, preserving rows, triggers, bindings, R2 references and recorded migration history. Phase 14 adds no migration. [Phase 13.5 migration procedure](CLOUDFLARE_DEPLOYMENT.md#phase-135-trial-configuration-and-templates)
4. **Release and smoke-test after approval.** Manually release the reviewed Worker with the verified bindings. Check health, configuration and trial registration restrictions. Verify public catalogue/detail parity, scheduled-open display without sensor data, and existing public gallery/menu URLs and validators. Use authorized owner and admin sessions to verify history, the exact overview, private media access and isolation from another tenant and anonymous callers. Verify a public and authorized private realtime subscription and polling recovery, then verify an approved physical Android device's normal accepted and duplicate ACK against existing telemetry. Confirm any test writes and expected cleanup in advance. Record the deployed version, metrics and smoke outcomes. [Protocol](SENSOR_PROTOCOL.md) · [Media runbook](R2_MEDIA_RUNBOOK.md)
5. **Rollback on failed smoke checks.** Halt the rollout. Restore a verified R2-compatible Worker version with its bindings after approval, or prepare an approved forward fix if the platform disallows that version. Code rollback leaves D1, R2, KV and Durable Object data in place. Keep additive `0020` applied. Treat a database recovery as a separate incident with explicit approval and a plan for receipts and writes after the recovery point. Recheck existing URLs, auth and replay after recovery. [Rollback procedure](R2_MEDIA_RUNBOOK.md#rollback)

### Phase 15 handoff

The local Phase 14 evidence is ready for a security and reliability handoff. Start Phase 15 only after explicit approval. Carry forward verification of production access boundaries, restricted backups and rollback, alert thresholds, physical-device replay under reconnect/quota pressure, and an approved rollout checklist. Keep indexes, counters and historical rollups, raw retention and receipt storage proposals, adaptive cadence, DO routing/hibernation redesign and paid capacity as separate architecture decisions. The current exact-count scan, single-database growth, connected lease costs and cold workload limits remain operational constraints.
