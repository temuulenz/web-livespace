# Cloudflare production deployment

**Deployed and verified on 2026-11-16:** https://livespace.temuulenbayarjargal.workers.dev. The signed-in dashboard confirmed Workers Free; the existing Worker was updated with D1 and SQLite Durable Objects. Twelve production checks passed, including admin login, WSS, durable ACK/replay, 30-second heartbeat and native browser polling. Physical Android verification remains separate. Detailed resource/version IDs, private token handoff and recovery are below.

## Architecture

[Wrangler configuration](../wrangler.jsonc) retains Worker name `livespace`. Static Assets receives only the allow-listed site copied by [asset preparation](../scripts/cloudflare-assets.mjs). API and WebSocket routes run before assets. The separate [Worker backend](../cloudflare/worker.mjs) uses D1 for users, hashed sessions, cafe assignments, hashed device credentials, measurements and permanent replay receipts. A SQLite-backed application coordinator runs API work under the Durable Object CPU budget, including bounded photo processing. Per-device SQLite-backed Durable Objects coordinate hibernatable WebSockets and persist rate counters. D1 `batch()` atomically commits measurement, latest diagnostics and receipt before ACK. Latest values are derived from history, not a competing latest-state table.

Scrypt keeps the existing format and parameters (N=16384,r=8,p=1,64-byte output). Hash/verify run through internal Durable Object RPC because the Free HTTP Worker CPU limit is too small for password hashing. Credentials are never sent to an external service. Session cookies are HTTP-only, SameSite=Lax and Secure over HTTPS. Device tokens are shown once, stored as SHA-256 hashes, and rechecked per message and authorization sweep.

Public updates use same-origin polling every 10 seconds, and private dashboards retain their bounded polling. The November 16 deployment stored images in D1 with a 1 MiB per-photo limit. Phase 12 production uses private R2 and a 10,000,000-byte decoded upload limit. See [Phase 12 R2 production deployment and recovery](#phase-12-r2-production-deployment-and-recovery).

## Local verification

```bash
npm ci
npm run cf:migrate
npx wrangler d1 execute livespace --local --file cloudflare/seed.sql
npm run cf:check
npm run cf:dev
```

Wrangler serves locally on port 8787 by default. Use loopback for emulator verification; use the existing Node fallback for private-LAN plaintext rehearsal. The Cloudflare adapter rejects insecure WebSockets on non-loopback hosts. This is a development emulator; production does not depend on it.

Create the first local admin without storing a plaintext password in SQL or source:

```bash
read -rsp 'Admin password: ' LS_ADMIN_PASSWORD; echo
export LS_ADMIN_PASSWORD
node scripts/cloudflare-admin.mjs admin@example.mn /tmp/livespace-admin.sql
unset LS_ADMIN_PASSWORD
npx wrangler d1 execute livespace --local --file /tmp/livespace-admin.sql
rm /tmp/livespace-admin.sql
```

For remote bootstrap after authorization, the exact apply command is `npx wrangler d1 execute livespace --remote --file /tmp/livespace-admin.sql`.

For production, prefer the guarded [bootstrap apply helper](../scripts/cloudflare-apply-bootstrap.mjs), which suppresses SQL/hash output and removes the SQL file after success. The private file contains a password hash and is mode 0600. Use a private temporary directory on a shared machine. The command intentionally resets the matching account password and promotes it to admin; use it only for the intended admin.

## Manual remote actions after review and explicit authorization


### Verified production resources — 2026-11-16

The signed-in dashboard confirmed **Free / $0 / Current plan** in account `9e5256db4932b2064ca5982039f4e121`. GitHub Builds is enabled for `temuulenz/web-livespace`, production branch `main`, no build command, deploy command `npx wrangler deploy`, root `/`. These settings were inspected and left unchanged. **A later push to main can replace this manual deployment; include the reviewed migration files before using that pipeline.** No Git operation was performed by the agent.

The existing Worker `livespace` is deployed as version **`d7bb9048-7a60-4fca-8ef6-f8ed48287041`** at **https://livespace.temuulenbayarjargal.workers.dev**. D1 `livespace` was created only after verifying the empty resource list; UUID **`40e181a5-4058-4f82-bdf2-e26c79392056`**, region WEUR. This UUID and account ID are pinned in [configuration](../wrangler.jsonc). All four remote migrations, INSERT OR IGNORE demo seed and private INSERT-only admin bootstrap succeeded. Both SQLite DO classes/bindings deployed successfully. No paid service was enabled.

The old public frontend was downloaded into `.artifacts/production-before/2026-11-15T19-23-41.351Z/assets` (47 known public assets). The former version was `7f8beb8f-ecc3-4288-980a-ad4e0cc09fba`. Retain this backup as evidence of the earlier static deployment. It contains public files only, not D1 data.

The available Wrangler OAuth token still cannot query billing/GitHub Builds APIs (403), but the authenticated dashboard inspection resolved that access blocker. Do not mistake those CLI limitations for a failed account verification.

The resources above **already exist**. Do not rerun `d1 create livespace` or recreate the Worker. The commands below document setup/update procedures, not outstanding actions for this release.

Check the account is on **Workers Free** and keep it there. In Workers & Pages → `livespace` → Settings → Builds, inspect the production branch, build command and deploy command. GitHub integration can deploy pushes automatically; disable automatic production builds while staging this migration. This session does not push anything. There is no repository GitHub workflow to prove the dashboard settings.

```bash
npx wrangler login
npx wrangler whoami
npx wrangler deployments list --name livespace
npx wrangler versions list --name livespace
npx wrangler d1 list
```

Record the existing deployment/version and retain the old frontend artifact before deployment. Reuse an existing suitable D1 database if present. Otherwise the user may create one Free-plan D1 database:

```bash
npx wrangler d1 create livespace
```

For a fresh installation only, set `database_id` to the returned UUID. This release already has the verified production UUID in [wrangler.jsonc](../wrangler.jsonc). Do not change the Worker name or enable paid services. The SQLite Durable Object namespaces (`SensorGateway` and `AppBackend`) are created by the configured `new_sqlite_classes` migration on the authorized deployment; do not create a second production Worker.

```bash
npx wrangler d1 migrations apply livespace --remote
npx wrangler d1 execute livespace --remote --file cloudflare/seed.sql
```

Generate the admin SQL using the local command above, apply it with `--remote` instead of `--local`, and delete it. No application-wide signing secret is needed: sessions and device tokens use random 256-bit credentials and store hashes. Cloudflare CLI credentials belong in the local Wrangler credential store or protected Cloudflare/GitHub secrets, never in source. If a future integration genuinely requires a Worker secret, set it interactively with `npx wrangler secret put SECRET_NAME --name livespace`; do not add dummy secrets.

Only after tests, rollout gates, resource IDs and explicit deployment authorization:

```bash
npm run cf:check
npx wrangler deploy
curl --fail https://livespace.temuulenbayarjargal.workers.dev/api/v1/health
```

Do not switch the account to Paid to bypass an error. A successful local test does not validate deployed CPU budgets or Note 4 TLS compatibility.

### Secure production bootstrap and one-time device token

After the account plan, exact D1 UUID and migrations are verified, prepare a fresh admin locally without putting its password in arguments or chat:

```bash
node scripts/cloudflare-bootstrap.mjs temuulenbayarjargal@icloud.com .artifacts/production-secrets
node scripts/cloudflare-apply-bootstrap.mjs .artifacts/production-secrets
```

The directory is mode 0700; credential files are mode 0600 and git-ignored. The SQL is INSERT-only and refuses an existing email rather than resetting someone else's password. Use the existing admin login if that account already exists. `admin.json` holds the generated password for the user to retrieve **locally in a private editor or password manager**; never paste it into chat or attach it as an artifact.

After authorized deployment, the prepared production smoke test reads that file privately, registers `LS-NOTE4-001` at cafe `I` as a real `sensor`, and registers a separate simulated demo device. It never prints either bearer token:

```bash
BROWSER_PATH=/path/to/chromium BROWSER_NO_SANDBOX=1 node scripts/cloudflare-production-verify.mjs .artifacts/production-secrets
```

If newly issued, the physical token is stored in `.artifacts/production-secrets/LS-NOTE4-001.token`, mode 0600. Transfer it directly into the Android app's private settings using a secure local method; do not email it, commit it or paste it into chat. Alternatively, sign in to `#admin` and register the device there to view the token once. If the device already exists and its token is unavailable, use the admin's explicit credential-rotation action; the smoke test does not rotate an existing physical sensor automatically. A simulator token is saved separately as `LS-SIM-DEMO-001.token` and must never be used by the real phone.

The production test was executed successfully: **12 checks passed** on 2026-11-16, recorded in `.artifacts/production-verification.json`. It reused the newly registered physical device without rotating its credential on the second run. It checks HTTPS, admin auth, registration, WSS, durable ACK/readback/duplicates, an actual 30-second control ping, reconnect replay, history and optional browser polling. Never collect real-source test readings from a virtual device. Simulated verification readings remain explicitly simulated in history.

## Physical Android and simulator

1. Open `https://livespace.temuulenbayarjargal.workers.dev/#admin`, sign in as the seeded admin, select the target cafe, set live data mode and actual opening hours. Keep the real cafe assignment ID.
2. Register device `LS-NOTE4-001`, kind `sensor`, test **off**, enabled **on**, assigned to that cafe. Copy its token once. A simulator must use a separate `simulator` registration and token.
3. Android URL: **`wss://livespace.temuulenbayarjargal.workers.dev/ws/sensors`**. Header: **`Authorization: Bearer <physical-device-token>`**. `schemaVersion` is numeric **1**; `deviceId` is `LS-NOTE4-001`; `locationId` is the exact assigned cafe ID.
4. Follow the unchanged [v1 JSON/ACK/outbox contract](SENSOR_PROTOCOL.md). Use normal Android/OkHttp certificate verification, UTC timestamps, a persistent UUID per reading and SQLite outbox replay. No USB, ADB, tunnel, localhost or custom domain is needed.
5. **Approved heartbeat:** configure Android OkHttp `pingInterval(30, TimeUnit.SECONDS)`. Cloudflare automatically replies to protocol control pings without waking the hibernating object. Missing pong fails the client socket; reconnect in `onFailure` with backoff/jitter and replay unchanged outbox messages. Node continues server-originated pings and also answers client pings. Ping/pong never refreshes telemetry. Initial single-device telemetry interval is **15 seconds**; the observation stale threshold remains **30 seconds**.

For the separately registered virtual sensor:

```bash
read -rsp 'Simulator token: ' LS_SENSOR_TOKEN; echo
export LS_SENSOR_TOKEN
npm run sensor:simulate -- --url wss://livespace.temuulenbayarjargal.workers.dev/ws/sensors --device LS-SIM-001 --location ACTUAL_CAFE_ID --interval 15000 --people 8 --noise=-37.1
unset LS_SENSOR_TOKEN
```

## Browser demonstration

Open the production cafe page after health succeeds. Verify the simulated label for the CLI, people count, dBFS unit, timestamp and status. Change the CLI count; polling updates the existing UI within about 10 seconds. Confirm the Canvas stays a visualization and unknown seats stay unknown. Sign in to owner/admin dashboards for battery and temperature; guest responses must omit them. Open history and switch source/5/15/60-minute buckets. Stop the simulator and verify offline status. Repeat with the phone's separate real registration using the approved heartbeat settings after production deployment and registration.

## Free-plan budget and limitations

Official limits checked 2026-11-16: [Workers](https://developers.cloudflare.com/workers/platform/limits/) 100,000 requests/day and 10 ms HTTP CPU; [D1](https://developers.cloudflare.com/d1/platform/pricing/) 5 million rows read/day, 100,000 rows written/day, 5 GB total; [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) 100,000 requests/day, 13,000 GB-s/day and SQLite-only availability on Free. D1 Free databases are limited to 500 MB each and 50 queries per invocation; inspect current [database limits](https://developers.cloudflare.com/d1/platform/limits/). Free limits fail requests when exceeded; this configuration does not authorize an upgrade.

### Measured D1 budget

`npm run cf:write-budget` runs the **same atomic ingestion helper** in disposable local workerd/D1, reading `meta.rows_written`. Three successive accepted frames each measured **[7, 1, 2] = 10 row writes**:

| Operation | Writes per accepted frame | Included maintenance |
| --- | ---: | --- |
| Measurement insert | 7 | Data row + five indexes + AUTOINCREMENT sequence |
| Device last-seen/diagnostics update | 1 | Existing row; no indexed field changes |
| Permanent replay receipt insert | 2 | Receipt row + composite primary-key index |

A duplicate performs **zero D1 writes**. Protocol ping/pong performs **zero D1 writes**. Authorization alarms read D1; they update a device only when an invalidated connection changes status. Normal connect/disconnect has at most one D1 row write per actual status change. No-op status writes and the extra post-commit receipt read were removed. These are local engine measurements; confirm actual production D1 metrics before sustained operation. Measurements exclude admin/session/bootstrap and intermittent connection/status writes.

| Telemetry interval | 1 device: writes/day | 3 devices: writes/day | 5 devices: writes/day |
| --- | ---: | ---: | ---: |
| 5 seconds — short demo | 172,800 | 518,400 | 864,000 |
| 15 seconds | 57,600 | 172,800 | 288,000 |
| 30 seconds | 28,800 | 86,400 | 144,000 |
| 45 seconds | 19,200 | 57,600 | 96,000 |
| 60 seconds | 14,400 | 43,200 | 72,000 |

Initial production recommendation: **one device at 15 seconds** (57,600/day), **three at 45 seconds** (57,600/day), **five at 60 seconds** (72,000/day). Real and simulated devices count together. These estimates leave headroom under 100,000 D1 writes/day; retries, admin traffic and any other databases share account quotas. Five-second operation remains supported for a short demo: two devices for one hour consume about **14,400 writes**, before overhead. Stop demo simulators after use.

The committed configuration uses `LS_SENSOR_EXPECTED_INTERVAL_SEC=15` and `LS_SENSOR_STALE_AFTER_SEC=30`. For three continuously reporting devices set expected cadence **45** and stale threshold **105**; for five set **60** and **135**. These are explicit freshness thresholds based on observation time, never on pongs. History coverage uses the configured expected cadence; do not change it silently while comparing historical coverage. The Node fallback keeps its existing defaults.

Durable Object writes have a separate Free allowance: one rate-counter write/message, roughly one alarm write plus one admission-lease update per 30-second sweep, and connection initialization/cleanup. At the recommended 15/45/60-second fleet cadences, approximate steady DO row writes/day for 1/3/5 devices are **11,520 / 23,040 / 36,000**, excluding retries/schema initialization. DO requests include alarms, admission RPC and application API requests. WebSocket control pings do not invoke the JavaScript message handler or write counters. Hibernation avoids idle duration; active time is accounted at 128 MB per object. Actual production metrics remain authoritative.

One visible public tab polling every 10 seconds makes about 8,640 API requests/day, each invoking the application coordinator; private dashboards add requests. D1 reads and DO duration can become limiting before connection admission. A 500-connection cap is not a Free-plan capacity promise. Never enable paid billing to bypass a quota error.

History queries, latest-state window views and many live cafes can amplify row reads and subrequests. Device admission is bounded to 500 using a shared SQLite Durable Object lease registry; it is not a Free-plan capacity promise. IP/login HTTP limits remain isolate-local and can reset on eviction. Server-ping direction differs by the approved transport adaptation; quota/load validation and physical Android verification are not complete. There is no automatic retention or migration of a development laptop's private database/photos. The seed contains only labelled demo cafes, no users or credentials. Optional ML remains absent.

## Rollback

Use the [R2-aware version rollback](R2_MEDIA_RUNBOOK.md#rollback) for a code or version-configuration incident. Use the separate [data recovery procedure](#disaster-recovery-and-release-checklist) for lost, corrupt, or mismatched data. The local Node fallback has its own SQLite data and is suitable for rehearsal.

## Disaster recovery and release checklist

The focused local rehearsal is `node tests/cloudflare-recovery.mjs` after installing the locked dependencies. It needs local Git history containing 91b5f3a to read the original 0015 and 0016 migrations. It uses generated fixture bindings, disposable state and synthetic media and telemetry.

### What must be recovered together

| Store or dependency | Authoritative contents and recovery boundary |
|---|---|
| D1 | Café records and ownership, accounts and roles, auth versions, sessions and sensor credential hashes, application claims, measurements and durable replay receipts, media pointers and journals, quota ledgers, and the migration ledger. A point-in-time D1 restore can rewind all of these together. A D1 export contains schema and rows. Back up and verify R2, Durable Objects, KV, version configuration and secrets independently. |
| Private R2 | Actual public and private images, thumbnails and historical bytes. Capture verified copies and a restricted manifest of exact keys, size, SHA-256, HTTP content type and custom metadata, linked to the D1 checkpoint. Preserve pointer, tenant and ledger consistency. |
| Durable Object SQLite | SensorGateway admission/rate state, BrowserRoom snapshots and versions, and AnalyticsAggregator pending counters and event receipts. D1 retains authoritative sensor receipts and flushed analytics. Keep the existing namespaces, class history and bindings on version rollback. A restart with storage intact differs from losing the storage. Provider per-object recovery is a separate remote action and was not rehearsed. [Durable Object storage and PITR](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api) |
| Cache and KV | Public cache can refill from authoritative data. Account for stale projections and browser reconnect on recovery. Preserve the approved TEMPLATES KV namespace and back up custom templates separately if that binding is provisioned. Checked-in production has no Templates binding and optional public KV and analytics intake are off. Verify their actual deployed states. |
| Worker version, bindings and secrets | Record active and candidate version IDs, source revision, compatibility settings, binding names and target IDs, assets, flags and DO migration history. Inventory deployed secret **names and owners** through an approved channel and use secure re-entry if needed. The reviewed Worker uses bindings and D1 credential hashes with no separate application signing secret in repository configuration. Keep operator credentials and one-time sensor bearers in approved restricted custody. A D1 dump cannot reconstruct a raw bearer from its hash. |

### Predeployment and recovery approval

1. **Confirm the target and release controls.** Verify external Cloudflare and source integration automatic deployments are disabled before any approved Git or release action. Record the live Worker and all active versions, routes, D1, private R2, Images, assets, DO classes/namespaces and any approved KV bindings. Confirm R2 privacy, Images headroom, D1 growth and daily quota headroom, monitoring ownership, and the approved GPS reference. Keep the tested 15-second pilot cadence and 30-second freshness threshold.
2. **Reconcile the migration ledger.** Verify the live schema and ledger before an approved release. Check the historical 0015/0017 rename and historical 0016 gallery before treating 0020 as pending. Stop on unexpected pending entries, mismatched tables or indexes, or inconsistent ledger history. Keep additive migrations applied on Worker rollback. [Phase 13.5 migration checks](#phase-135-trial-configuration-and-templates)
3. **Capture a restricted checkpoint.** After explicit production access and backup approval, agree a consistency window and record its UTC cutoff and any D1 bookmark. Record deployment and D1 IDs, schema/ledger revision, backup checksum and proof of access restrictions. Use a restricted destination for the D1 export and independent verified R2 manifest/copies. Freeze and drain media mutations if needed for consistency, using only an approved R2-aware mechanism. Account for any writes accepted after the checkpoint. Keep separate current recovery material before attempting an older restore. Cloudflare documents seven days of D1 Time Travel for eligible databases on Workers Free. Confirm actual production eligibility and bookmark availability. Time Travel overwrites the target database in place. It is not an isolated restore rehearsal. [D1 export and import](https://developers.cloudflare.com/d1/best-practices/import-export-data/) · [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
4. **Rehearse before approval to activate.** Check an isolated restore with SQLite integrity and foreign-key checks, ledger and media quota totals, exact private and public media bytes, disabled registrations, session/role scope, and durable replay. Prefer a reviewed Worker rollback for code or binding defects. Separately approve database restore, selective R2 recovery, credential changes, production migrations, and the manual rollout. If the platform rejects the version, use a reviewed forward fix with current bindings. [R2 rollback](R2_MEDIA_RUNBOOK.md#rollback)
5. **Verify after the approved action.** Check readiness and server errors, tenant isolation, authorized owner/admin operations, anonymous denial, public registration restrictions, public gallery and menu URLs, private R2 and authorized 304 behavior, and browser realtime reconnect. Confirm an approved physical Android device over WSS with normal certificate verification, accepted ACK after commit, duplicate ACK with the original acceptance time, and offline queue replay. Agree any production test writes separately. Record the version, smoke outcomes, and who may approve rollback.
6. **Decide when to stop.** Pause rollout for authorization or R2 visibility regressions, incorrect binding targets, migration surprises, acknowledged telemetry or receipt mismatch, sustained readiness errors, or quota pressure confirmed against provider usage. Review D1 errors, R2 missing-object responses, WSS failures/reconnect and ACK trends against the pre-release baseline. Recheck after every recovery action before reopening writes. Quota exhaustion alone calls for backoff and usage triage.

### Incident decisions

| Scenario | Safe recovery sequence |
|---|---|
| Failed Worker deployment or wrong runtime bindings | Stop the rollout. Compare active and intended version and binding targets, variables and secret inventory. Approve a reviewed R2-capable version rollback or forward fix. Smoke-test current data through the corrected bindings. |
| D1 migration failure | Record the error, ledger and schema, and isolate further changes. Compare with the predeployment snapshot. Rehearse an additive correction in a disposable copy. Treat any data rewind as a separate incident decision and preserve the ledger evidence. |
| Corruption or accidental deletion | Stop affected writes through a separately approved control. Preserve the current recovery material and the proposed prior point. Restore an export in isolation and compare changed rows, references, security state and acknowledgments. Prefer a reviewed selective repair when possible. Approve any in-place recovery and verify its post-checkpoint loss before reopening writes. |
| Missing R2 object | Check the current tenant, object key, variant, hash and ledger state. Verify a separately retained copy and its metadata. After approval, restore only the still-referenced object and verify existing URLs and authorized access. Keep staging/retired accounting and evidence. |
| R2 outage | Check binding and provider status. Preserve current pointers and previously active images. If needed, approve media write freeze with R2 reads enabled. An eligible public cache hit can still serve current data. Keep strict R2 on the existing delivery path and resume writes after read and quota checks pass. |
| Durable Object restart | Reconnect sensors and browsers and verify D1-derived state. Check lease expiry, existing retry/backoff and fresh browser snapshots. If attached storage itself was lost, assess each object's pending analytics/budget state separately before considering provider PITR. |
| Interrupted telemetry, lost ACK or offline replay | Preserve queued envelopes and message IDs. Reconnect and retry unchanged. A committed frame returns its original duplicate ACK while a failed write remains eligible for retry. After any D1 rewind, reconcile receipt, measurement and device records before allowing replay; clients may have dropped acknowledged frames. |
| Expired or revoked credentials | Reauthenticate through the normal supported flow. Verify current role, tenant, device assignment and revocation state. Only an approved operator should issue or rotate a sensor credential. Reapply security changes made after a restored checkpoint before reopening access. |
| Cloudflare quota exhaustion | Verify actual quota and reset window, maintain backoff, and let Android retain pending telemetry. Pause nonessential operator work or costly traffic through approved controls. Check headroom and resume gradually with read/ACK verification. Keep the D1 and R2 recovery points intact. |

**Proposed targets, pending owner approval and production rehearsal.** Begin incident triage within 15 minutes. Target 30 minutes for a reviewed code-only rollback and four hours to validate an isolated data recovery. Propose a verified paired D1/R2 checkpoint immediately before each approved deployment and at most 24 hours old during the pilot. Target zero loss of acknowledged telemetry and current revocations at write reopening. A stale checkpoint alone cannot meet that target. Record any proven data loss and obtain an explicit incident decision if reconciliation cannot meet it. These are service targets, not measured recovery times or promises of provider availability.

## Current device token handoff

`LS-NOTE4-001` is registered at **I**, kind **sensor**, enabled, test mode off. Its one-time token is at:

```text
/home/temuulen/Documents/web/web-livespace/.artifacts/production-secrets/LS-NOTE4-001.token
```

The directory is mode 0700 and the file mode 0600. Open it locally in a private editor to transfer the value into Android settings; do not paste it into chat or source. The admin login is likewise stored privately in `admin.json` in that directory. No token/password/hash was printed. The intermediate admin SQL was removed after successful bootstrap. These files are git-ignored and are not registered as downloadable artifacts.

The separate `LS-SIM-DEMO-001` at I is explicitly simulated. Only explicitly simulated verification readings were persisted during smoke testing; no real physical readings were manufactured. The phone has not yet connected. The demo simulator is stopped, so its status can be offline while history remains available.

## Historical recovery configurations

The old static snapshot and Phase 7.2 feature shutdown configs are unsupported. Their build hooks now stop deployment. Their historical settings are retained in [the static recovery config](../wrangler.recovery.jsonc) and [the Phase 7.2 recovery config](../wrangler.phase72-recovery.jsonc). Use the [current R2-aware recovery procedure](R2_MEDIA_RUNBOOK.md#rollback).

### Observed resource snapshot

After the first two verification runs, Wrangler reported D1 size **168 kB**, **1,294 rows read** and **166 rows written** over the preceding 24 hours. These counters can lag and include setup/admin traffic; they are not a steady-state per-device rate or complete Workers/DO account usage. The same accepted-frame SQL measured 10 writes/message locally, which remains the cadence planning basis. No paid service, R2 or custom domain was activated. Keep the 15-second initial physical sensor cadence and stop unused simulators.

## Phase 7.2 deployment preparation (not deployed)

The [Phase 7.2 report](PHASE7_2_REPORT.md) records the earlier local rollout. Durable Object class migrations must remain cumulative, and production D1, R2 and any approved KV bindings must remain attached. The current [architecture and rollout gates](CLOUDFLARE_ARCHITECTURE.md) describe the production target.

## Phase 12 R2 production deployment and recovery

Production media reads use the private R2 binding. The default Wrangler configuration enables R2 and leaves media maintenance off for production builds. The development configuration and `npm run cf:dev` keep R2 disabled. Review the production build and its bindings. Verify that automatic deployments remain disabled in the source integration and in Cloudflare. Check the active version before running older deployment or recovery commands.

The frozen R2 version `5d5a74ec-08bf-4be0-9a1a-0aa297d07e23` and writable version `f6ca7055-405b-4d55-9734-d7cee4d7ba20` are historical evidence. Verify the current deployment, bindings and target compatibility at recovery time using the [R2 rollback procedure](R2_MEDIA_RUNBOOK.md#rollback).

Legacy binary cleanup uses the authenticated Super Admin migration route in maintenance mode. Verify the exact rows, destination objects, and backup before removing payloads. The application-photo path deletes only the corresponding row from the binary-only `photo_bytes` table. The menu and historical paths clear only the `bytes` column. D1 still holds image references, ordering, and metadata.

Keep the checksum-verified pre-cleanup D1 export outside Git in a restricted directory. Restore it into a separate SQLite database and check integrity, foreign keys, and media hashes. If a binary must be recovered, restore only the verified payload to its original image ID after checking the current image and object references. Insert a missing application payload or fill a still-null menu or historical payload. Leave existing bytes and newer references intact. A whole-database restore would rewind unrelated production changes.

## Phase 13.5 trial configuration and templates

### Approved manual rollout

1. Review the branch diff and resolve the E2E assertion approval. Confirm automatic deployments remain disabled in the source integration and Cloudflare dashboard. Record the active Worker version and validate a retained recovery version against the [R2 rollback procedure](R2_MEDIA_RUNBOOK.md#rollback). Plan an R2-aware forward fix if no compatible version is retained.
2. Verify the production account and Worker `livespace`, the existing D1 and R2 bindings, Images and all cumulative Durable Object classes. Confirm `LS_R2_MEDIA_ENABLED=1`, the approved maintenance mode and both registration flags at `0`. Record any approved `TEMPLATES` binding. Verify production separately from local fixtures.
3. After explicit approval for production access, back up D1 to a restricted location and inspect `d1_migrations` and the pending list for the production database: `npx wrangler d1 migrations list livespace --remote --config wrangler.jsonc`. The historical `0015_r2_media.sql` was renamed unchanged to `0017_r2_media.sql`; `0018` and `0019` add optimization and gallery mappings. The earlier, distinct `0015_platform_settings.sql` has no current runtime consumer. Historical `0016_cafe_photos.sql` is represented by idempotent migration `0020_historical_gallery_schema.sql`. If an older R2 migration name is recorded and current R2 schema migrations are listed as pending, stop for ledger and schema reconciliation.
4. Apply the approved additive pending migrations only after confirming the ledger matches the schema. When the pending list contains only `0020`, use `npx wrangler d1 migrations apply livespace --remote --config wrangler.jsonc` following explicit mutation approval. Preserve existing rows, triggers, indexes, R2 objects and the D1 ledger. Never seed production.
5. After explicit release approval, deploy the reviewed Worker manually with `wrangler.jsonc`. Verify readiness, existing public gallery/menu URLs, a private application URL with authorized and anonymous requests, scheduled-open state without sensor data, trial signup denial, and existing login. Use read-only production checks where possible. Verify a representative Android v1 device’s normal ACK and replay behavior through approved existing telemetry. Record the deployed version and leave automatic deployments disabled.

### TEMPLATES provisioning after separate approval

1. Confirm the signed-in production account matches `account_id` in `wrangler.jsonc`. Run `npx wrangler kv namespace list --config wrangler.jsonc` to find an existing approved namespace. If none exists and resource creation is approved, run `npx wrangler kv namespace create TEMPLATES --config wrangler.jsonc --no-update-config`.
2. Add the returned production ID as `{"binding":"TEMPLATES","id":"RETURNED_NAMESPACE_ID"}` in the production `kv_namespaces` array. Keep the existing development namespace in its own account. Preserve other bindings and flag values. Verify with local KV emulation before manual rollout.
3. After approval to deploy the binding, check that public `GET /api/v1/templates` returns `source: "kv"` and the built-ins. Verify an anonymous create is denied. After separate approval for the test write, use an admin session to `POST /api/v1/admin/templates` with an unused smoke-test ID and a valid minimal template. Verify the template in the list, then delete it with `DELETE /api/v1/admin/templates/:id` and verify its absence. Allow time for KV propagation. Keep the namespace attached to compatible recovery versions. Until provisioning, built-ins stay available and mutations return 503.

A Worker rollback changes code, traffic, and version bindings while retaining D1, R2 and KV data. Keep migration `0020` applied during rollback. See the [recovery checklist](R2_MEDIA_RUNBOOK.md#rollback).
