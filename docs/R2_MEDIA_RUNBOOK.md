# Phase 12 R2 media runbook

The repository deploys a Wrangler Worker named `livespace` and routes application APIs through its existing `AppBackend` Durable Object. The Node/SQLite server continues to use its local storage. D1 migration 0004 introduced private application photo blobs, 0007 added dormant optional R2 pointers, and 0009–0010 added menu image blobs, references, and limits. The audited main configuration had the R2 flag off and no bucket binding. The production ledger includes 0015 platform settings and 0016 historical café photos.

Legacy Worker URLs include `/api/v1/files/photos/:id` for private application photos and `/api/v1/[owner/]cafes/:cafe/menu/products/:product/image` for menu images. The Owner UI includes a product version query string on its menu image URLs. The public UI uses the stable menu URL. The production snapshot contains a historical public cover. Its compatibility routes are `/api/v1/cafes/:cafe/photos` and `/api/v1/cafes/:cafe/photos/:photo/file` plus their authorized owner read forms. Application photo IDs and positions stay private and are never treated as public cover selections. Existing static assets are outside the migration inventory.

## Binding, validation, visibility and quota

One private Standard bucket named `livespace-media` is configured as `MEDIA_BUCKET`. There is no public bucket endpoint, CORS configuration or R2 access credential in the application. Object keys have the form `cafes/<encoded cafe id>/<cover|gallery|menu>/v1-<UUID>.<ext>`. Thumbnails have their own versioned WebP keys under `thumbnails/` and follow the main image’s quota, visibility and deletion lifecycle. Request a thumbnail by appending `?variant=thumbnail` to the existing image URL. Legacy application photos go into `gallery/` and are accessible only through their existing authorized photo route. Public cover and gallery use the new existing-Worker route family `/api/v1/cafes/:cafe/images`. List cover and gallery metadata there or list and create gallery entries at `/images/gallery`. Read a cover at `/images/cover` and a gallery image at `/images/gallery/:id`. Owner and Super Admin paths add `owner/` or `admin/` before `cafes/`. Owner mutations accept a JSON `image` data URL, the current `version` for updates and deletes, and optional `position` for gallery ordering. Private photo PUT takes a JSON `image` and current `If-Match` ETag. Private photo DELETE uses `If-Match`. Approved Super Admins can use the admin-prefixed menu image route.

Migration 0017 adds a D1 object ledger, atomic quota triggers, migration checkpoints, a cover/gallery association table, and an additive exact-size field for new menu media. Existing menu size constraints and legacy counters are retained for legacy rows. Reservations count immediately, including old and new objects during replacement. The ledger releases bytes after successful deletion. Incomplete uploads and failed deletions remain charged until reconciliation. Defaults use decimal units of 10 MB per image, 100 MB per cafe, 8 GB overall, and 80% for warnings. The partnership form has a separate aggregate JSON limit of approximately 13.3 MB to bound memory across 3–4 images. Super Admin can read `GET /api/v1/admin/media/usage` and update `upload_bytes`, `cafe_bytes`, `global_bytes`, or `warning_percent` via PUT. Maximum upload and global settings are capped at their initial safety ceilings.

New R2 uploads check the JPEG, PNG or WebP container, require a matching MIME type, and enforce an 8192-pixel side limit and a 20-megapixel area limit. Images decodes and re-encodes uploads as WebP at up to 1600 pixels for cover/gallery, 1000 for menu and 400 for thumbnails. Output checks enforce dimensions, aspect ratio and no upscaling. The Worker rebuilds the WebP container without EXIF, XMP or other unrecognized chunks and clears the metadata flags. Both variants must pass verification before they are staged. A conversion failure preserves the active image. The byte-for-byte legacy migration keeps its source checksum and does not require Images or consume transformation attempts.

Migration 0018 adds thumbnail relationships and a durable, atomic budget of 4,000 attempts per UTC month. The Worker reserves one attempt before each binding call, including distinct variants and failed calls. Client retries reserve new attempts. Super Admin can see current usage via the existing media usage endpoint. Cloudflare Images Free includes 5,000 unique transformations monthly and rejects new transformations after the allowance. The application counter covers only LiveSpace upload calls. The production account’s active plan and other Images use still require dashboard verification. [Images pricing](https://developers.cloudflare.com/images/pricing/) · [Images binding](https://developers.cloudflare.com/images/optimization/binding/)

The checkpoint's former 0015 migration was renamed to 0017 before deployment. Git history shows a reverted `0015_platform_settings.sql` and `0016_cafe_photos.sql`. Applying 0017–0019 to the restored production schema was tested. Migration 0019 adds the historical photo-to-R2 mapping. It leaves the original metadata and binary intact. Review the recorded production migration names before applying. If any database already records the checkpoint-only `0015_r2_media.sql`, stop and review that history before applying the renamed migration. Use fresh disposable state for local rehearsal. The migration CLI inventories historical rows as a separate kind. It retains original IDs, café associations, dimensions, order and cover selection in `cafe_photos`, and records verified R2 keys in `r2_media_historical`. On a schema without the historical table, this inventory is empty. The bridge serves retained source bytes independently of the R2 mapping. The cutover reads the R2 mapping and preserves the same URLs.

R2 Standard includes 10 GB-month, one million Class A and ten million Class B operations monthly. Beyond that Cloudflare publishes $0.015 per GB-month, $4.50 per million Class A and $0.36 per million Class B, with billing-unit rounding and free egress. Uploads use PUT and HEAD. A public cache miss incurs a GET. Independent migration verification reads the destination, and reconciliation listing uses Class A operations. Deletes are free under current R2 pricing. Use the R2 dashboard for account-wide operation usage, daily high-water storage and billing. The app quota only covers ledger-managed objects, so other bucket contents, out-of-band writes, test probes and other workloads still count. Also verify request and CPU headroom under Workers and D1 Free before release. [R2 pricing](https://developers.cloudflare.com/r2/pricing/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

## Cache and deletion

Each public file read checks active metadata and publication in D1 before looking up bytes in the Cache API, then confirms the same image is still eligible before returning a cached body, a storage result, or a conditional response. The cache key includes a digest of the immutable object version. Public API URLs are stable and require browser revalidation on each reuse. Conditional requests use strong content ETags and accept weak client validators for GET and HEAD. Private reads only use the authenticated route and bypass shared cache. The final authorization for R2 media checks the active session, current permission and image reference together. An authorized 304 validates the current D1 reference and ETag. Unconditional R2 GET and HEAD also verify storage metadata. A publication or ownership change observed by the final check withholds the response. Old cache keys are purged locally on mutation where supported. Cloudflare Cache API contents and deletion are data-center-local. Because old object versions are unreachable from active pointers, stale entries in other locations cannot be selected after a replacement or deletion. Do not configure an external cache rule that bypasses the Worker on image endpoints. Previously downloaded copies and browser cache copies cannot reliably be withdrawn. [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

Deletion atomically removes an active reference and retires its object before physical deletion. Shared menu image bytes are deleted after their last association is removed. A failed physical delete returns an error and leaves a charged, retryable journal record. A comparable failure after a replacement may leave the new image active while the retired object awaits deletion. R2-only reads never use retained D1 blobs on errors. Public cache hits can still serve currently eligible images during an R2 outage.

Super Admin reconciliation is `POST /api/v1/admin/media/reconcile`. Start with `{"dry_run":true,"scan":true}`. Continue using returned `after` and `cursor` until their respective scans finish. Set `journals:false` after the journal scan completes or `scan:false` after the bucket scan completes. To retry deletion, freeze and drain media writes, then send `{"dry_run":false}`. Optionally include `"scan":true` to inspect old untracked objects under the managed prefix and `"recount":true` to rebuild usage atomically from the ledger. Scan may delete only managed keys that are more than one hour old with no ledger or active/source reference. Uncertain staging writes also have a one-hour safety window. Retired objects can be retried immediately during maintenance. Foreign bucket keys, legacy-source keys and the test prefix need separate operator review.

## Production procedure after approval

Run commands from the Phase 12 checkpoint. Use an approved terminal, a private directory, and the existing account, Worker and D1 database. GitHub Builds may deploy from `main`. Confirm the source and keep automated production builds paused during the rollout. Test the rollback path in local emulation first. The instructions below require explicit approval before any remote run.

### 1. Record and back up the current deployment

```bash
umask 077
backup_dir=$(mktemp -d)
export backup_dir
npx wrangler deployments list --name livespace > "$backup_dir/deployments.txt"
npx wrangler d1 migrations list livespace --remote > "$backup_dir/migrations.txt"
npx wrangler d1 export livespace --remote --output "$backup_dir/pre-phase12.sql"
sha256sum "$backup_dir/pre-phase12.sql" > "$backup_dir/pre-phase12.sql.sha256"
```

Store the version ID and encrypted copy of the backup. It holds user records and image bytes. Confirm D1 migration history and whether any legacy R2 pointers exist. For a legacy R2 pointer, confirm the object is accessible from the approved binding and separately back it up with its checksum. If the original objects live in another bucket, stop and arrange an approved, checksummed transfer before proceeding. Factor those existing bytes into the R2 headroom manually. The audited repository has no active legacy R2 binding.

### 2. Create or reuse the single Standard bucket and verify its privacy

```bash
npx wrangler r2 bucket list
# Run create only if the bucket is absent.
npx wrangler r2 bucket create livespace-media --storage-class Standard --update-config=false
npx wrangler r2 bucket info livespace-media
npx wrangler r2 bucket dev-url get livespace-media
npx wrangler r2 bucket domain list livespace-media
npm run cf:check
```

Expect no public `r2.dev` access and no public custom domain. Use the committed binding in `wrangler.jsonc`. Check the dashboard for Workers Free, Images Free and account usage. The Wrangler config declares `IMAGES`. Confirm Free eligibility before any deployment using that configuration. Retain the existing Durable Object, KV and telemetry configuration.

### 3. Apply the additive D1 migrations 0017–0019 and deploy the bridge with media writes frozen

```bash
npx wrangler d1 migrations apply livespace --remote
npx wrangler deploy --durable-objects-code-update-mode immediate \
  --var LS_R2_MEDIA_ENABLED:0 --var LS_MEDIA_MAINTENANCE:1
npx wrangler deployments list --name livespace
```

Record the bridge version for rollback. Ensure application and menu image writes now return a maintenance error and let any in-flight requests drain. Confirm private photos and public menu images still load from their legacy sources. Record a second consistent, frozen backup.

```bash
npx wrangler d1 export livespace --remote --output "$backup_dir/frozen.sql"
sha256sum "$backup_dir/frozen.sql" > "$backup_dir/frozen.sql.sha256"
```

### 4. Run the approved remote integration probe and dry-run

Use a current Super Admin session cookie from the signed-in browser. Enter it into a shell prompt with history and command tracing disabled. The probe writes and deletes only a synthetic object under `_test/r2-integration/`.

```bash
set +x
media_origin=https://livespace.temuulenbayarjargal.workers.dev
read -rsp 'Super Admin ls_session cookie: ' media_cookie
printf '\n'
printf 'Cookie: %s\n' "$media_cookie" | curl --fail-with-body --silent --show-error \
  -H @- -H 'Content-Type: application/json' -d '{}' "$media_origin/api/v1/admin/media/probe"

printf '%s\n' "$media_cookie" | node scripts/media-migrate.mjs dry-run "$media_origin" \
  "$backup_dir/dry-run.jsonl" --remote-approved
```

Expect `{"verified":true}`, zero migration failures and `projectedLimitsExceeded:false`. Inspect every inventory row, associations in the frozen backup and quota headroom. A stale unfinished menu record with no binary is reported as `no_binary`. Corrupt, missing, unfinished-with-bytes and unknown-layout entries block successful verification and require explicit remediation. Validate the remote authorization and Cache API behavior using approved fixtures. The probe alone confirms binding operations.

### 5. Copy, verify independently and cut over with writes still frozen

```bash
printf '%s\n' "$media_cookie" | node scripts/media-migrate.mjs copy "$media_origin" \
  "$backup_dir/copy.jsonl" --remote-approved
printf '%s\n' "$media_cookie" | node scripts/media-migrate.mjs verify "$media_origin" \
  "$backup_dir/verify.jsonl" --remote-approved
```

Each copy reserves bytes, verifies the destination against source bytes, and updates the pointer and checkpoint atomically. An interrupted run can be rerun from the start. Already-copied images are independently re-read and verified without another upload. Repeat after fixing failures and reconcile abandoned reservations with media writes frozen. Inventory must match across dry-run and verify. The restored production rehearsal covered 20 objects and 1,231,639 bytes. Investigate any discrepancy from this baseline against a fresh frozen snapshot. Investigate discrepancies before switching. If verification exits nonzero, stay on the bridge.

```bash
npx wrangler deploy --durable-objects-code-update-mode immediate \
  --var LS_R2_MEDIA_ENABLED:1 --var LS_MEDIA_MAINTENANCE:1
npx wrangler deployments list --name livespace
curl --fail --silent --show-error "$media_origin/api/v1/health"
curl --fail --silent --show-error "$media_origin/api/v1/ready"
```

With known IDs from the reports and session cookies from approved test accounts, replay these requests. Inspect headers and compare bytes against the legacy reads. Run them again with `If-None-Match` to confirm 304 for unchanged content. Confirm owner-only paths reject guests and other cafe owners, and Super Admin usage is restricted. Verify authentication, cafe and menu metadata, sensor/live endpoints and WSS remain available. Exercise actual near-limit requests and published-image cache behavior with approved fixtures before opening writes.

```bash
curl --fail --silent --show-error -I \
  "$media_origin/api/v1/cafes/$cafe_id/menu/products/$product_id/image"
curl --fail --silent --show-error -H "If-None-Match: $image_etag" -I \
  "$media_origin/api/v1/cafes/$cafe_id/menu/products/$product_id/image"
printf 'Cookie: %s\n' "$media_cookie" | curl --fail --silent --show-error \
  -H @- -I "$media_origin/api/v1/files/photos/$photo_id"
```

### 6. Separately approve legacy cleanup, then reopen writes

Stop for separate approval before deleting legacy binaries. Retain the encrypted backups and the verify report. Cleanup performs an independent verification immediately before each D1 deletion or NULL update. It keeps image metadata, references and D1 tables. Source objects from a preexisting R2 layout require a separately approved cleanup plan.

```bash
printf '%s\n' "$media_cookie" | node scripts/media-migrate.mjs cleanup "$media_origin" \
  "$backup_dir/cleanup.jsonl" --remote-approved --cleanup-approved
printf '%s\n' "$media_cookie" | node scripts/media-migrate.mjs verify "$media_origin" \
  "$backup_dir/post-cleanup-verify.jsonl" --remote-approved
npx wrangler deploy --durable-objects-code-update-mode immediate \
  --var LS_R2_MEDIA_ENABLED:1 --var LS_MEDIA_MAINTENANCE:0
unset media_cookie
```

Repeat API verification with an approved owner and a Super Admin. Save the released Worker version, record the approved flags, and verify that automatic deployments stay disabled. The Phase 12 bridge started in legacy mode. Current production configuration enables R2. Reconcile failed deletions and monitor R2/D1 usage.

### Rollback

1. Record the active Worker version, verify the existing production account and review a retained recovery version. Its code must serve current private application media, historical gallery and menu URLs. It must use the same D1, private R2, and required Durable Object bindings and retain `LS_R2_MEDIA_ENABLED=1`. Match the trial signup policy and the `TEMPLATES` binding when provisioned. The old static and Phase 7.2 configs cannot serve R2-only media and their build hooks reject use.
2. After explicit authorization, use the Worker dashboard or `npx wrangler rollback REVIEWED_VERSION_ID --name livespace --config wrangler.jsonc`. Rollback changes Worker traffic and version configuration. It preserves the current state of D1, R2, KV and Durable Objects. Cloudflare may reject a target after changes to Durable Object class lifecycles or when a bound resource is unavailable. If no compatible version remains, prepare an approved forward fix with the current binding configuration. [Cloudflare Workers rollback documentation](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
3. If writes need freezing, use a reviewed R2-aware version with `LS_MEDIA_MAINTENANCE=1` and R2 reads enabled. Verify authenticated private reads, anonymous denial, and the existing public URLs. Keep additive D1 migrations applied. If binary recovery is necessary, verify the private backup in a disposable database and prepare a selective restore against current references and deletions. Keep production rows and R2 objects intact.

The earlier pre-cleanup bridge served retained D1 image bytes during migration. Its historical use is recorded below. An R2-off version is unsafe for current R2-only references. A retained R2-capable version also needs current session and tenant authorization, disabled trial registrations, migration 0020 compatibility, and Android v1 ACK and replay checks before activation. Historical version IDs are evidence of prior operation. Verify the current retained target independently.

Keep the R2 copy and manifest separate from the D1 export. Restore to an isolated private bucket and compare the exact immutable keys, checksums, lengths, MIME and checksum metadata, parent/thumbnail relationships and D1 quota totals. Collect new post-checkpoint references and deletions before recommending selective production recovery. Leave legacy D1 images in their existing state and use the approved strict R2 route for active media. See the [disaster recovery checklist](CLOUDFLARE_DEPLOYMENT.md#disaster-recovery-and-release-checklist).

## Minimal remote Images integration test

Requires separate approval. Confirm Workers Free, Images Free, current transformation headroom and R2 Standard headroom in the signed-in dashboard. Use an approved isolated Worker or preview and disposable D1 state. Attach only the approved private bucket and restrict writes to the `_test/r2-integration/` prefix with a dedicated test harness. The production image endpoints generate live keys and must not be used as the test harness.

1. Run one redacted JPEG carrying EXIF/XMP and a wide test image through the real binding. Verify decoded bytes, WebP MIME, exact expected dimensions, no upscaling, and absence of EXIF/XMP chunks and flags in both variants.
2. Exercise malformed and truncated images, including a valid container with corrupt compressed pixels. Confirm rejection and no stored output. Simulate a failure after the first transform and check that the old active pointer remains intact.
3. Try one near-10 MB, high-pixel-count fixture, then a controlled concurrent pair. Capture Worker and Durable Object CPU, wall time, outcomes and budget deltas. Gate rollout on memory headroom, clean rejection under load, and verified budget behavior. Delete and verify removal of only the test-prefix objects.

Step 7.1 added pre-parse backpressure and narrower classification of the confirmed Images PNG decoder exception. Step 8.1 replaces the accumulated JSON string with streaming base64 decoding into a shared, bounded allocation. The focused remote retest passed with one concurrent request admitted and one asked to retry. Durable Object CPU and memory samples were unavailable. Review the test scope and the conservative sizing model before rollout. [Isolated results](../tools/r2-integration/RESULTS.md)

## Step 8.1 seeded production-snapshot rehearsal

The timestamped backup remains out of Git. A disposable restored copy and local Wrangler R2 emulator completed dry-run, copy, independent checksum verification, and a repeated copy with no extra PUTs. There were 20 legacy objects (one historical café cover, four private application photos and 15 menu images), totaling 1,231,639 bytes. The migration used zero Images transformations. No legacy binary was deleted.

The same one historical cover, 11 visible menu products, and all four authenticated application image URLs returned exact bytes, content type and content length in bridge, R2, and rollback mode. Conditional requests returned an empty 304 only for matching validators. Anonymous private requests returned 401. The menu bridge normalizes BLOBs through explicit hexadecimal projection, validates recorded checksums and lengths, and keeps conditional handling distinct from unconditional response bodies. The R2 cache uses a new key namespace and checks cached metadata after access and publication checks. Authenticated media never uses the shared cache.

The upload parser preserves the existing JSON and data URL contract and accepts 10,000,000 decoded bytes. It replaces values with small placeholders, parses bounded metadata separately, and caps that metadata at 64 KiB and 32 levels. It decodes image strings in-place into a single arena of at most 10,001,538 bytes for the whole form. It retains no full base64 string or reconstructed JSON body. WebP output uses fixed primary and thumbnail buffers (4 MB and 1 MB) and may take one additional sanitized copy. Admission remains one media upload at a time per isolate.

For sizing, the read phase holds the 10.002 MB arena, at most one accepted transport chunk up to the 13.336 MB envelope, and bounded parser/metadata state (budget 2 MB). The transform phase budgets 10.002 MB of source, up to 12 MB for a primary output, an output chunk and potential sanitization copy, up to 3 MB for thumbnail temporaries, 2 MB for metadata and up to 4 MB of R2 handoff allowance. These phase estimates are approximately 25.4 MB and 31 MB of simultaneously reachable or modeled application/handoff data. The upload-slot design leaves roughly 97 MB of the published 128 MB isolate envelope for runtime, unresolved platform buffering, garbage-collector overhead, and unrelated work. This is a planning margin rather than a proof of deployed peak usage. Oversize chunks are rejected before the parser copies them.

In a standalone Node 26 benchmark using a synthetic exact-10 MB JPEG and 64 KiB transport chunks, the streamed parser benchmark, including fixture encoding and checksum validation, took about 514 ms wall and 565 ms process CPU. Sampled deltas were 28,430,336 bytes RSS, 11,839,506 bytes ArrayBuffer memory and 4,603,832 bytes JS heap used. The input producer was allocated before the baseline sample. These metrics overlap and must not be summed. They exclude production Images service and production Durable Object runtime measurements. Keep media writes frozen through the next approved migration and delivery checks before considering cutover or reopening uploads.

## Local checks

```bash
npm ci
node --test tests/media.test.mjs
```

The focused suite uses a disposable D1 and R2 emulator with test-only sessions and objects. It tests dry-run, copy, repeated copy, verification and separately gated cleanup. The suite uses a sharp-backed contract double for fault injection and the Wrangler offline Images emulator for an HTTP smoke test. Neither verifies the deployed Cloudflare Images service. No production resource is needed for local checks.
