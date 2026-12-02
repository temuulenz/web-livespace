# Phase 7.2 capacity and operating budgets

Local preparation dated 2026-11-16. These are account-wide planning ceilings, not a guarantee of free operation. No remote resources or plans were changed. At the time of Phase 7.2, analytics, R2 writes and KV were disabled. See the Phase 14.6 model below for the current capacity review.

## Official limits verified for this review

| Resource | Free allowance | Internal target |
| --- | --- | --- |
| Workers | 100,000 requests/day; 10 ms CPU/request | <50,000/day; aim <5 ms CPU |
| D1 | 5 million rows read/day; 100,000 written/day; 5 GB total; 500 MB/database | <2.5 million; <50,000; <250 MB for the existing database |
| SQLite DO compute | 100,000 requests/day; 13,000 GB-s/day | <50,000; <6,500 GB-s |
| SQLite DO storage | 5 million rows read/day; 100,000 written/day; 5 GB total | <2.5 million; <50,000; <2.5 GB |
| KV | 100,000 reads/day; 1,000 writes/deletes/lists each/day; 1 GB | <50,000 reads; 400 write attempts; <0.5 GB |
| R2 Standard | 10 GB-month; 1 million Class A and 10 million Class B operations/month | <5 GB-month; <500,000 A; <5 million B |
| Cron | 5 triggers/account; 10 ms CPU/invocation on Free | No cron introduced |

The existing single D1 database must stay below its separate 500 MB Free database ceiling; account storage headroom cannot raise that ceiling. See [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).

Sources: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/), [R2 pricing](https://developers.cloudflare.com/r2/pricing/). DO alarms count as requests; each setAlarm counts as a row written; index changes and deletes also consume writes. Incoming WebSocket messages have provider-specific request accounting; outgoing fan-out is not one Worker invocation per recipient. Hibernation avoids idle duration billing only while the object is actually hibernating. Local tests cannot prove that billing state.

## Measurements and projections

`node scripts/d1-read-budget.mjs` measures local D1 row metadata against 10,000 disposable readings. The optimized summary retains four reads and empty legacy lookup zero. `npm run cf:write-budget` measures ten writes per accepted uncalibrated observation, with duplicates/control pings requiring no telemetry writes. These costs exclude other endpoints, authorization, DO storage and retention.

| Sensors | Cadence | Telemetry D1 writes/day | Under 50,000 target? |
| --- | --- | ---: | --- |
| 1 | 30 seconds | 28,800 | Yes, before other writes |
| 3 | 60 seconds | 43,200 | Limited headroom |
| 5 | 60 seconds | 72,000 | No |
| 10 | 60 seconds | 144,000 | Exceeds hard limit |

Ten continuously reporting sensors need cadence longer than 173 seconds just for telemetry to fall below 50,000 writes/day; choose additional margin for replay and management, and deliberately configure expected cadence and stale thresholds together. No cadence is silently changed by this patch. Calibrated SPL may add index writes. At the existing 15-second cadence, even one sensor uses 57,600 writes/day.

For 100/500/1,000 daily users with one 30-minute visible session, ten-second polling costs 18,000/90,000/180,000 live requests/day. Three cafe subscriptions/session with 10% reconnect overhead project 330/1,650/3,300 upgrades/day. At ten other dynamic requests/user, projected browser dynamic requests become 1,330/6,650/13,300/day. Sensor upgrades, recovery, images, owner tools, cold histories and abuse are extra. Static asset-first requests bypass Worker code. These are workload assumptions, not measured daily production totals.

The local matrix script tests 1/3/5/10 cafes and corresponding sensors with 50/100/500 simultaneous browsers, reconnect waves, duplicate sensor replay, owner requests, R2 image authorization/ETags, KV cold restart and analytics bursts. See `.artifacts/phase72-load.json` and the Phase 7.2 report for measured timing and completion status. It is a short load test, not a 24-hour soak or proof of internet delivery latency. Browser concurrency is independent of daily active users.

Local allocated D1 storage growth is obtained from SQLite/WAL/SHM file sizes in the disposable persistence directory. PRAGMA page_count is not permitted by the D1 authorizer, and the Wrangler CLI omits size_after metadata for this probe. File sizes include WAL allocation and do not measure logical production database size. Local process CPU seconds include workerd overhead and cannot establish the deployed 10 ms per-request limit. Memory counters and query latency rings exposed through authorized `/api/v1/admin/resources` are diagnostic samples, not account billing totals. DO SQL cursor row counts and alarm write attempts must be reviewed alongside D1. The 1,000-event/cafe/day analytics admission bound does not guarantee the account-wide DO write budget for ten cafes.

## Degradation and rollout gates

Disable optional analytics first; keep R2/KV opt-in. D1 quota failures return explicit `d1_quota_exhausted`, 503 and Retry-After, with 15-minute backoff. Sensors receive storage_failed without accepted ACK, retaining replay obligations. Previously loaded real readings age normally; cached information must not be relabelled fresh. Physical Android retry/outbox behavior remains unverified.

Before rollout, review actual account usage and migration scan cost, set fleet cadence, reserve replay budget, and monitor real CPU/duration/storage. R2 application limits cannot guarantee zero charges. Do not enable billing or paid plans as a workaround. No remote benchmark or production traffic was generated for this review.

## Phase 14.1 capacity model

Inputs measured on local D1 or derived from the existing code are in the [Phase 14.1 baseline](D1_OPTIMIZATION_REPORT.md#phase-141-audit-and-baseline). The model is illustrative. It uses continuously connected sensors and a constant average load, with no production load tests.

Per café assume one reporting sensor at 60 s, two concurrent room browsers over eight busy hours, 300 ordinary API calls/day and 10% of that browser concurrency falling back to 10 s polling (576 additional Worker calls/day). Use another two upgrades/day per café for the simple Worker estimate. Visitors, reconnect storms, private dashboards, other projects on the account, asset exceptions and R2 requests can change this mix.

| Cafés / sensors | Peak room browsers | Frames/day | D1 writes/day | D1 sensor reads/day (approx.) | Worker requests/day (modeled) | DO requests/day (modeled) | Raw history + receipts MB/day |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 2 | 4 | 2,880 | 28,800 | 28,800 | 1,756 | 17,260 | 2.46 |
| 10 | 20 | 14,400 | 144,000 | 144,000 | 8,780 | 86,300 | 12.33 |
| 25 | 50 | 36,000 | 360,000 | 360,000 | 21,950 | 215,750 | 30.83 |
| 50 | 100 | 72,000 | 720,000 | 720,000 | 43,900 | 431,500 | 61.66 |
| 100 | 200 | 144,000 | 1,440,000 | 1,440,000 | 87,800 | 863,000 | 123.32 |

DO formula per café/day is approximately 8,630 scoped events or billed requests in this model. It includes 2,880 gateway alarms, 2,880 admission RPCs, 1,440 room notification RPCs, 72 billed-equivalent incoming sensor messages, 876 AppBackend HTTP calls, 480 busy-hours room alarms, and two upgrades. Coalescing, maintenance alarm timing, dashboard traffic and misses affect real totals. Two clients per active room can receive around 960 snapshots per café during busy hours if each 60 s sample gets one refresh. Outbound WebSocket messages do not count as DO request charges. Raw Worker calls and DO requests are separate estimates.

DO SQL has one rate-window write per observation, one lease refresh per gateway alarm, and one stored room snapshot per refresh. That is roughly 4,800 logical SQL writes per café/day under these assumptions, plus alarm scheduling, metadata and lifecycle activity. Use platform accounting to establish the billable number. DO duration requires active-object time rather than connection time because hibernation is enabled. The local burst throughput is not a capacity figure.

**First modeled aggregate bottleneck is D1 daily writes.** With no headroom, 100,000 writes/day fits six full-time 60 s sensors at 10 writes/frame. At the existing 15 s cadence, even two continuous devices would use 115,200 writes/day. Separately, the cold catalogue's fan-out approaches the documented Free query/subrequest ceiling near the 12-café fixture, and larger owner accounts can exceed it sooner. This is a platform risk inferred from the query shape. Local emulation did not enforce the production ceiling. At 10 cafés the storage model reaches the single-database 500 MB limit in roughly 40 days from telemetry alone without retention. D1 read projections exclude cold history, catalogue scans and private dashboard work.

Official Free limits checked 2026-12-01 include 5 million D1 reads/day, 100,000 D1 writes/day, 500 MB per D1 database, and 5 GB account D1 storage. Workers Free lists 100,000 requests/day, 10 ms CPU and 50 subrequests per invocation. SQLite-backed DO Free lists 100,000 requests/day, 13,000 GB-s/day, 5 million SQL reads/day and 100,000 SQL writes/day. R2 Standard separately includes 10 GB-month, 1 million Class A and 10 million Class B operations monthly. For scale only, 20 stored objects at 200 kB each and 20 read misses per day per café would imply 400 MB stored and about 60,000 monthly GETs at 100 cafés. Four two-variant uploads per café per month would add about 800 PUTs and 800 verification HEADs at that size. This illustrative estimate excludes migrations, listing, quota work and caching variation. The illustrative traffic assumptions do not represent actual billing or production utilization. [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/)

## Phase 14.2 reporting cadence

One continuously reporting sensor per café, at the measured typical cost of 10 D1 writes per frame. The columns show **telemetry writes/day** and exclude application traffic and maintenance. Calibrated SPL measured 11 writes/frame, so an entirely calibrated fleet would use 10% more than the table. The recommended planning ceiling here reserves 20,000 of the 100,000 daily D1 writes for application traffic, maintenance and variation. It is a write-budget ceiling, subject to DO and per-request limits.

| Interval | 2 cafés | 10 cafés | 25 cafés | 50 cafés | 100 cafés | Theoretical sensors | Planning ceiling |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 15 s | 115,200 | 576,000 | 1,440,000 | 2,880,000 | 5,760,000 | 1 | 1 |
| 30 s | 57,600 | 288,000 | 720,000 | 1,440,000 | 2,880,000 | 3 | 2 |
| 60 s | 28,800 | 144,000 | 360,000 | 720,000 | 1,440,000 | 6 | 5 |
| 120 s | 14,400 | 72,000 | 180,000 | 360,000 | 720,000 | 13 | 11 |

At 15/30/60/120 s, one sensor submits 5,760/2,880/1,440/720 frames per day. With the same browser and API assumptions as 14.1, modeled DO calls per café/day are approximately 13,166/10,142/8,630/7,874. Each accepted frame contributes a room notification RPC and a billable incoming-message fraction. This simple estimate holds the busy-hours room alarm allowance constant. Actual coalescing and alarm timing vary. The 30-second gateway and admission lease work stays in the model at every cadence. Offline connection events and the 600-second last-seen fallback are distinct from the configured 30-second observation stale threshold.

- **15 s** leaves about 15 seconds between a punctual report and the stale threshold after one expected interval. **30 s** leaves little room for network or scheduling jitter. **60 s** and **120 s** leave the observation stale for roughly half and three-quarters of an otherwise regular interval under current settings. The browser can refresh through realtime events or fallback polling, with the same timestamp semantics either way.
- Slower publication gives fewer occupancy and noise observations, delays changes and can miss brief peaks. It does not change calibrated SPL or dBFS accuracy per reported sample. Changing how the Android app samples or summarizes windows would require separate measurement. Browser refreshes during gaps do not create new observations. Hourly history coverage uses the expected cadence, so a cadence decision must review threshold and coverage settings together.
- Fewer frames can reduce transmission, retries and serialization. Camera inference, microphone capture and battery impact depend on device behavior and were not measured. The audit changed no cadence, staleness settings or Android code.

The Phase 14.1 links above identify the official Free limits. The [write attribution](D1_OPTIMIZATION_REPORT.md#phase-142-telemetry-write-attribution) explains the unchanged costs and approval requirements.

### Catalogue query headroom after Phase 14.3

A local 50-café cold catalogue fixture moved from 141 to 29 D1 statements while holding rows read at 829. The owner list moved from 442 to 20 statements and from 8,661 to 1,303 rows read. Warm public hits still use zero D1 reads. This reduces cold per-request query pressure, with no change to the write-based sustained sensor ceilings above. Larger catalogues remain subject to the documented Free query cap. See the [same-fixture comparison and limits](D1_OPTIMIZATION_REPORT.md#phase-143-catalogue-and-owner-query-baseline).

### Admin and history headroom after Phase 14.4

Admin overview now avoids per-device D1 calls and owner hourly reports avoid a global source/time walk for quiet cafés. The exact last-24-hours receipt-time count still scans the measurement table. In a 500,000-row local fixture, around ten such calls alone can consume a 5-million-read day. Exact 1-hour, 24-hour and 7-day aggregates still read eligible observations. These are local examples rather than projections of admin traffic. [Phase 14.4 evidence and index proposal](D1_OPTIMIZATION_REPORT.md#phase-144-admin-and-history-queries)

The local receipt-time index experiment reduced the count's reads by 97.7% but raised typical telemetry writes from 10 to 11. That would cost another 1,440 writes per continuous 60-second sensor per day and reduce the 120-second planning ceiling from 11 to 10 sensors under the existing 80,000-write allocation. With neither index deployed and no telemetry or cadence change, Phase 14.2's write-based capacity still applies.

### Realtime work after Phase 14.5

The D1 and Durable Object request ceilings in the existing model still apply. Accepted-frame D1 cost, room RPCs, lease renewals, alarm counts and broadcast payloads were unchanged. Locally the gateway executes one SQLite statement instead of two per frame while metered cursor rows stay the same. An empty room removes one room SQL read per ordinary telemetry notification. Under the 60-second model with no subscribers for the 16 hours outside the busy window, that would save roughly 960 room row reads per café/day. Every actual snapshot refresh also skips one room read. This lowers SQL work under the stated load model without increasing the supported sensor count. The 100,000-request and 13,000 GB-s Free limits still need independent monitoring. No production billing or heap claim follows from the local timings. [Phase 14.5 local baseline](D1_OPTIMIZATION_REPORT.md#phase-145-durable-objects-and-realtime-baseline)

## Phase 14.6 fleet capacity and retention

### Free allowances and planning allocations

Official Cloudflare limits checked on 2026-12-02. The allocations reserve at least 20% for normal application operations, replays, other account activity and spikes. Keep the earlier tighter internal targets where operationally useful. The modeled fleet and browser baseline below must fit within these allocations before spending the reserve. Daily quotas reset at midnight UTC. Use that boundary for usage reconciliation and Asia/Ulaanbaatar for business schedules and reports.

| Resource | Free | Planning allocation |
|---|---:|---:|
| D1 reads / writes per day | 5,000,000 / 100,000 rows | 4,000,000 / 80,000 rows |
| D1 storage | 500 MB/database and 5 GB/account | 400 MB/database and 4 GB/account |
| Workers requests/day | 100,000 | 80,000 |
| SQLite DO requests / compute per day | 100,000 / 13,000 GB-s | 80,000 / 10,400 GB-s |
| SQLite DO reads / writes per day | 5,000,000 / 100,000 rows | 4,000,000 / 80,000 rows |
| SQLite DO storage | 5 GB/account | 4 GB/account |
| KV reads, writes/deletes/lists per day | 100,000 reads and 1,000 each for writes, deletes and lists | 80,000 reads and 800 each. Existing app write-attempt cap is 400 when enabled. |
| R2 Standard per month | 10 GB-month, 1 million Class A, 10 million Class B | 8 GB-month, 800,000 A, 8 million B |
| Images unique transformations per month | 5,000 | 4,000 |

Workers Free has 10 ms CPU and 50 subrequests per invocation, and D1 Free permits 50 queries per invocation. These are separate from daily capacity and can fail before the daily budget is used. Phase 14.3's 50-café cold catalogue used 29 D1 statements and 829 reads, and the owner list used 20 statements and 1,303 reads on its fixture. Verify larger cold catalogues and large owner accounts locally before expanding. D1 Free Time Travel covers seven days. That backup window does not set a safe telemetry or replay lifetime. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) · [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/) · [Images pricing](https://developers.cloudflare.com/images/pricing/)

### Model inputs

- **Measured local coefficients.** Typical/SPL acceptance writes 10/11 D1 rows. Use 10 ingestion reads/frame for planning, rounded from nine measured typical reads. Calibrated room reads get a separate allowance below. A matching duplicate adds two D1 reads, zero D1 writes and zero room RPCs, plus gateway rate-window work. The gateway now executes one statement per frame with two cursor reads and one write. A warm admission renewal in the local probe used three reads and one write with one live lease. The Phase 14.5 snapshot encoding improvement (50 to four) saves serialization work without reducing the number of payloads delivered. [Write attribution](D1_OPTIMIZATION_REPORT.md#phase-142-telemetry-write-attribution) · [Realtime baseline](D1_OPTIMIZATION_REPORT.md#phase-145-durable-objects-and-realtime-baseline)
- **Traffic assumptions.** Use `C` cafés, `s` sensors/café and `S = C × s` total sensors. For each café retain Phase 14.1's 300 ordinary API calls, 576 fallback polls and two public room joins/day, with two public room browsers for eight busy hours. Each sensor makes one upgrade/day. Model business-hours reporting as eight hours with the socket closed outside those hours. A socket kept open overnight accrues the 24-hour lease cost. Assume even distribution inside operating hours, and no replay, abusive traffic or cold-start churn in the base workload. Public room work assumes typical device populations. Admin scans, private subscriptions, image traffic and unmatched histories are additional.
- **Derived variables.** `F = frames per sensor per operating day × S`. `B` is the frames during the eight browser-active hours (`F/3` for continuous operation and `F` for business hours). `L = connected hours × 120 × S` is the 30-second lease-renewal count. `R = B + 480 × C` allows one active-room refresh per busy-hour frame plus one maintenance refresh/minute. This deliberately budgets overlap separately. Real telemetry can coalesce at 500 ms or displace maintenance alarms.
- **D1 daily reads and writes.** Base read estimate for the modeled sensor, room and browser workload is `10F + L + (6 + 4(s−1))R + 10 × 876C` typical. The 6 per room refresh represents a typical four-read live projection plus café and inventory lookups. Additional sensors budget another four reads each. Calibrated SPL can enter the 30-result legacy lookup, so the SPL planning case adds `30R`. The 10 D1 rows per ordinary or polling request is a blended assumption for warm/cold reads. Add observed cache-miss, private and admin costs explicitly for any forecast. D1 accepted-frame writes are `10F` or `11F`, with approximately two device-status writes per daily socket cycle and separate normal application writes from the reserve.
- **Worker and DO requests.** Base Worker requests are `878C + S`. Asset-first static traffic bypasses Worker code. An API request served by AppBackend's in-memory cache still reaches the Worker and AppBackend. The edge config cache can skip AppBackend. The DO compute request model is `878C + 5S + 2L + 1.05F + R`, with the five events per device budgeting the upgrade, initial reserve, release and two status notifications. Each accepted frame produces a room RPC even for an empty room. Each incoming telemetry frame counts as 1/20 of a billed request. Protocol pings and outgoing ACKs and fan-out do not add billed messages. Platform request analytics show actual events before billing conversion. Duration remains unmeasured. At 128 MB per billed object, 10,400 GB-s/day is roughly 83,200 aggregate active object-seconds/day, including AppBackend and the coordinator. Concurrency and eligibility for hibernation matter.
- **DO SQL/day.** Approximate row reads are `2F + (2+S)L + B + 2R`. The admission term allows a scan of active leases on expiry sweep plus indexed lookup/upsert. It extrapolates a one-lease measured case and needs multi-lease verification. For writes use `F + 2L + 2R + B`: the rate window, lease upsert plus gateway alarm, room snapshot plus retry/maintenance schedule, and room alarm arming on busy-hour notifications. Startup, disconnect, `getAlarm` accounting where applicable, schema initialization, private fan-out, metadata and recovery are outside the modeled totals. Hot telemetry overwrites rate, lease and snapshot rows, so it does not accumulate a new DO SQL row/frame. For scale, 100 rooms with hypothetical 4 KB snapshots would hold about 0.4 MB of snapshot payload, plus SQLite/object overhead and other state. Actual payload distribution and DO allocation are unmeasured.

### Cadence, storage and freshness

The fixed rows apply to a perfectly periodic sensor. Adaptive rows are hypothetical. Use a 120-second stable report plus 15 change-triggered reports/hour for the central case, and a maximum of two additional triggers in any rolling five minutes (24/hour). No arrival-time or ACK latency guarantee is implied. Storage uses decimal MB and the Phase 14.1 fixture estimate of 856 bytes/accepted frame (718 raw/indexed measurement bytes + 138 receipt bytes), excluding other tables and extra SPL index space.

| Reporting | Frames/sensor 24 h / 8 h | Typical writes 24 h / 8 h | SPL writes 24 h / 8 h | Storage MB/day 24 h / 8 h |
|---|---:|---:|---:|---:|
| 15 s | 5,760 / 1,920 | 57,600 / 19,200 | 63,360 / 21,120 | 4.93 / 1.64 |
| 30 s | 2,880 / 960 | 28,800 / 9,600 | 31,680 / 10,560 | 2.47 / 0.82 |
| 60 s | 1,440 / 480 | 14,400 / 4,800 | 15,840 / 5,280 | 1.23 / 0.41 |
| 120 s | 720 / 240 | 7,200 / 2,400 | 7,920 / 2,640 | 0.62 / 0.21 |
| Adaptive central | 1,080 / 360 | 10,800 / 3,600 | 11,880 / 3,960 | 0.92 / 0.31 |
| Adaptive cap | 1,296 / 432 | 12,960 / 4,320 | 14,256 / 4,752 | 1.11 / 0.37 |

With the current 30-second stale threshold, a stable and punctual 15-second stream leaves about 15 seconds of jitter allowance. A 30-second stream leaves almost none. At 60 and 120 seconds the last observation would be stale about 50% and 75% of the time during steady operation. Expected history cadence also remains 15 seconds today. Regular 30/60/120-second streams occupy about half, a quarter and an eighth of the expected slots before loss, respectively. Slow reports miss brief occupancy changes and noise peaks between samples. The 120-second fixed scenario exceeds the stock Android setting cap of 60 seconds. Treat it as a future option. Observation staleness, the 30-second connection heartbeat, the 30-second gateway lease/revalidation interval and the 600-second last-seen offline fallback are separate. A slower stream on an open socket reduces frame work while lease work remains. A closed off-hours socket avoids the continuous lease budget and produces intentional history gaps.

**Adaptive design for a separate approval.** Keep local camera inference and audio sampling at their independently validated rates. Use change persistence or hysteresis to avoid movement jitter and prompt publication after a meaningful, durable occupancy change. Reserve the periodic report slot, coalesce additional changes within the suppression window, enforce the two-per-five-minute trigger budget and a minimum spacing such as 15 seconds, and send the latest valid snapshot when the next slot opens. Journal each report with an immutable ID before transmission, keep existing ACK semantics and bound outbox draining separately from live event generation. Replayed old observations should update only eligible history. Browser rooms continue to coalesce near 500 ms after commit and fall back to polling. Keep protocol-level liveness independent from observation freshness.

Summarize noise over defined, non-overlapping windows from local audio, with duration/coverage, calibration state and a separately defined transient peak if needed. Combine compatible samples in linear energy with duration weighting before converting to dB. Keep dBFS separate from calibrated SPL. Occupancy-triggered publishes must avoid double-counting audio windows and biasing hourly metrics toward busy periods. V1 fields cannot convey the proposed window and coverage metadata. Preserve v1 snapshot semantics while evaluating a separately versioned summary contract with explicit gap handling. Evaluate freshness during the stable interval, intentional off-hours, trailing open-hour windows, delayed/invalid observations, noise events shorter than the publication interval, and recovery after a full outbox. Use coverage based on observed durations or verified slots, without inferring that silent intervals were observed. Compare against a fixed-cadence capture on physical hardware before choosing thresholds or accepting new history semantics. Local CPU, battery, audio accuracy and change-trigger rates remain unmeasured.

### Representative fleets

All figures are modeled per day. D1 and DO reads include the stated baseline workload. Writes show accepted-frame D1 costs and modeled DO storage work. Multiply the per-sensor frame and storage rows above by the sensor count and substitute into the formulas for any of the four fixed intervals, both adaptive rates, and either operating window. For example, two continuous adaptive sensors at the cap generate 2,592 frames, write 25,920/28,512 D1 rows and add 2.22 MB/day.

| Cafés | Sensors/café | Schedule | Frames | D1 reads typical / SPL | D1 writes typical / SPL | D1 MB added | Worker requests | DO requests | DO SQL reads / writes |
|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 2 | 1 | 60 s continuous | 2,880 | 63,600 / 121,200 | 28,800 / 31,680 | 2.47 | 1,758 | 18,230 | 33,600 / 19,200 |
| 2 | 1 | 60 s business | 960 | 40,560 / 98,160 | 9,600 / 10,560 | 0.82 | 1,758 | 8,534 | 14,400 / 9,600 |
| 2 | 2 | 60 s business | 1,920 | 69,360 / 155,760 | 19,200 / 21,120 | 1.64 | 1,760 | 14,352 | 34,560 / 17,280 |
| 2 | 1 | Adaptive business | 720 | 36,720 / 87,120 | 7,200 / 7,920 | 0.62 | 1,758 | 8,042 | 13,200 / 8,640 |
| 10 | 1 | 60 s continuous | 14,400 | 318,000 / 606,000 | 144,000 / 158,400 | 12.33 | 8,790 | 91,150 | 398,400 / 96,000 |
| 10 | 1 | 60 s business | 4,800 | 202,800 / 490,800 | 48,000 / 52,800 | 4.11 | 8,790 | 42,670 | 148,800 / 48,000 |
| 10 | 2 | 60 s business | 9,600 | 346,800 / 778,800 | 96,000 / 105,600 | 8.22 | 8,800 | 71,760 | 480,000 / 86,400 |
| 10 | 1 | Adaptive business | 3,600 | 183,600 / 435,600 | 36,000 / 39,600 | 3.08 | 8,790 | 40,210 | 142,800 / 43,200 |
| 25 | 1 | 60 s continuous | 36,000 | 795,000 / 1,515,000 | 360,000 / 396,000 | 30.82 | 21,975 | 227,875 | 2,076,000 / 240,000 |
| 25 | 1 | 60 s business | 12,000 | 507,000 / 1,227,000 | 120,000 / 132,000 | 10.27 | 21,975 | 106,675 | 732,000 / 120,000 |
| 25 | 2 | 60 s business | 24,000 | 867,000 / 1,947,000 | 240,000 / 264,000 | 20.54 | 22,000 | 179,400 | 2,640,000 / 216,000 |
| 25 | 1 | Adaptive business | 9,000 | 459,000 / 1,089,000 | 90,000 / 99,000 | 7.70 | 21,975 | 100,525 | 717,000 / 108,000 |
| 50 | 1 | 60 s continuous | 72,000 | 1,590,000 / 3,030,000 | 720,000 / 792,000 | 61.63 | 43,950 | 455,750 | 7,752,000 / 480,000 |
| 50 | 1 | 60 s business | 24,000 | 1,014,000 / 2,454,000 | 240,000 / 264,000 | 20.54 | 43,950 | 213,350 | 2,664,000 / 240,000 |
| 50 | 2 | 60 s business | 48,000 | 1,734,000 / 3,894,000 | 480,000 / 528,000 | 41.09 | 44,000 | 358,800 | 10,080,000 / 432,000 |
| 50 | 1 | Adaptive business | 18,000 | 918,000 / 2,178,000 | 180,000 / 198,000 | 15.41 | 43,950 | 201,050 | 2,634,000 / 216,000 |
| 100 | 1 | 60 s continuous | 144,000 | 3,180,000 / 6,060,000 | 1,440,000 / 1,584,000 | 123.26 | 87,900 | 911,500 | 29,904,000 / 960,000 |
| 100 | 1 | 60 s business | 48,000 | 2,028,000 / 4,908,000 | 480,000 / 528,000 | 41.09 | 87,900 | 426,700 | 10,128,000 / 480,000 |
| 100 | 2 | 60 s business | 96,000 | 3,468,000 / 7,788,000 | 960,000 / 1,056,000 | 82.18 | 88,000 | 717,600 | 39,360,000 / 864,000 |
| 100 | 1 | Adaptive business | 36,000 | 1,836,000 / 4,356,000 | 360,000 / 396,000 | 30.82 | 87,900 | 402,100 | 10,068,000 / 432,000 |

The one-device continuous 15-second pilot writes 57,600 typical or 63,360 SPL rows/day before application overhead. Two continuous devices at that cadence would surpass the hard D1 write quota. Ten cafés at one 60-second device for eight hours fit the modeled daily ceilings, including 48,000/52,800 D1 writes and 42,670 DO requests. Two devices at each of those ten cafés exceed the 80,000 D1 and DO write allocations. At 25 cafés, one business-hours 120-second device each would fit the D1 frame-write allocation at 60,000/66,000 but model 94,375 DO requests and 96,000 DO writes. The adaptive central case there exceeds both 80,000 write allocations. Its capped case would use 108,000/118,800 D1 writes before application work. At 100 cafés, the assumed HTTP and fallback traffic already exceeds the 80,000 Worker planning allocation. Scale using measured schedule, active leases and cache traffic, and consider an explicitly compatible storage/capacity change before expanding the live fleet.

AppBackend retains 5-second public snapshots, a 60-second health cache and up to 10 minutes for shared eligible history responses. Private/report traffic and new history keys can keep hitting D1. Public request coalescing and cache invalidation stay in place. The 60-second edge config cache can save backend DO calls. The disabled public-profile KV path contributes zero base traffic. A warm public hit saves D1 work while the Worker request and applicable DO invocation still count. Track this distinction when replacing the blended estimate with observed cold/warm proportions. [Cache strategy](CACHE_STRATEGY.md) · [Phase 14.4 history measurements](D1_OPTIMIZATION_REPORT.md#phase-144-admin-and-history-queries)

### Raw retention and continuing receipts

The table shows **raw measurement and index MB** for each proposed horizon after reaching steady state, with the last three columns tracking receipt growth and the no-retention baseline. A latest-row exception, legacy data, other tables, storage overhead and calibrated index growth are additional. These are scenarios and do not set a policy.

| Fleet | 7 days raw | 30 days raw | 90 days raw | 365 days raw | Receipts MB/day | Receipts MB/year | One year with all raw + receipts MB |
|---|---:|---:|---:|---:|---:|---:|---:|
| One pilot device, 15 s (24 h/day) | 28.95 | 124.07 | 372.21 | 1,509.52 | 0.79 | 290.13 | 1,799.65 |
| Two devices, 60 s (24 h/day) | 14.47 | 62.04 | 186.11 | 754.76 | 0.40 | 145.07 | 899.83 |
| Ten devices, 60 s (8 h/day) | 24.12 | 103.39 | 310.18 | 1,257.94 | 0.66 | 241.78 | 1,499.71 |
| Twenty-five devices, adaptive central (8 h/day) | 45.23 | 193.86 | 581.58 | 2,358.63 | 1.24 | 453.33 | 2,811.96 |

One continuous 15-second device adds about 4.93 MB/day including receipts. From an empty telemetry footprint it reaches the 400 MB planning level in about 81 days and the 500 MB database ceiling in about 101 days. At 30 days of retained raw data the same device would still use about 414 MB by the end of year one (124 MB raw + 290 MB receipts). Seven days of raw history lowers that year-one estimate to about 319 MB and threatens existing history use. The ten-café 60-second business-hours example reaches 400 MB in about 97 days without retention. A 90-day raw policy there would consume about 552 MB including one year of receipts. These optimistic timings exclude existing data and any additional storage overhead. To estimate the alert date against an observed baseline, divide remaining planned storage by the measured daily growth. Storage reclamation after deletion and real SPL page growth need separate measurement. See the [retention and replay decisions](D1_OPTIMIZATION_REPORT.md#phase-146-retention-and-capacity).

### R2 and Images

Telemetry adds no R2 objects. Illustrate existing private R2 Standard media with 20 stored objects of 200 kB each per café, 20 daily GET misses per café, and four two-variant uploads per café/month with a HEAD for each variant. At 2/10/25/50/100 cafés this is 8/40/100/200/400 MB steady stored, 16/80/200/400/800 Class A PUTs per month, and about 1,216/6,080/15,200/30,400/60,800 Class B GETs and HEADs per month. These quantities alone fit the R2 Standard Free inclusions, with zero modeled incremental R2 charge. They exclude other account usage, variants, listing, recovery traffic and changes to hit rates. If all 20 daily misses per café also traversed the Worker separately from the HTTP baseline, add 40/200/500/1,000/2,000 Worker requests/day respectively. Private authorization, D1 references and quota writes remain separate. Bound new combinations of source and transformation parameters independently. Four uploads and two unique transformations per upload would use up to 800 transformations/month at 100 cafés under that narrow workload. Keep normal R2 reads, access controls, and authorized cache behavior. [R2 pricing](https://developers.cloudflare.com/r2/pricing/) · [Images pricing](https://developers.cloudflare.com/images/pricing/) · [Media runbook](R2_MEDIA_RUNBOOK.md)

### Phase 14.7 pilot release conditions

Propose one continuously reporting sensor using the existing 15-second cadence and 30-second observation stale threshold. Keep replay receipts, current realtime and R2 behavior, and existing configuration. The pilot proposal calls for no new permanent indexes, automatic data retention or deletion, adaptive reporting, protocol revisions, or paid infrastructure.

At 57,600 typical or 63,360 calibrated SPL D1 writes/day before application, connection and retry overhead, one continuous sensor fits the modeled 80,000-row planning allocation. Two continuous 15-second sensors exceed the 100,000-row hard write limit from telemetry alone, even before simulator and other account usage. Any additional continuous sensor requires approval of workload and cadence, stale and history-coverage settings, active lease budget, and production quota/storage evidence. Validate physical-device behavior and measure cold catalogue and owner workloads before expanding. More cafés can require a separate capacity decision even at lower reporting rates.

Modeled growth is about 4.93 MB/day including 0.79 MB/day for receipts, and the 400 MB database planning allocation would be reached in approximately 81 days from an empty telemetry footprint. **Before release, verify actual production storage, establish monitoring and quota alerts, and assign responsibility for reaching an approved retention or capacity decision before the planning threshold.** Base the alert lead time on current storage plus observed growth and retain enough time to rehearse recovery. Monitor UTC-day D1 reads and writes, Worker/DO requests, DO duration/SQL, and existing R2/Images usage against their own allowances. Storage, billing and capacity here remain projections until measured in the target account. [Release checklist](D1_OPTIMIZATION_REPORT.md#proposed-production-rollout-checklist)
