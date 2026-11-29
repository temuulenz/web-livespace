# Phase 12 R2 media runbook

The repository deploys a Wrangler Worker named `livespace` and routes application APIs through its existing `AppBackend` Durable Object. The Node/SQLite server continues to use its local storage. D1 migration 0004 introduced private application photo blobs, 0007 added dormant optional R2 pointers, and 0009–0010 added menu image blobs, references, and limits. The audited main configuration had the R2 flag off and no bucket binding. The latest existing D1 migration was 0014.

Legacy Worker URLs include `/api/v1/files/photos/:id` for private application photos and `/api/v1/[owner/]cafes/:cafe/menu/products/:product/image` for menu images. The Owner UI includes a product version query string on its menu image URLs. The public UI uses the stable menu URL. There were no dynamic cover or gallery endpoints, cover selections, or public cafe photo records to import. Application photo IDs and positions stay private and are never treated as public cover selections. Existing static assets are outside the migration inventory.

## Binding, validation, visibility and quota

One private Standard bucket named `livespace-media` is configured as `MEDIA_BUCKET`. There is no public bucket endpoint, CORS configuration or R2 access credential in the application. Object keys have the form `cafes/<encoded cafe id>/<cover|gallery|menu>/v1-<UUID>.<ext>`. Thumbnails have their own versioned WebP keys under `thumbnails/` and follow the main image’s quota, visibility and deletion lifecycle. Request a thumbnail by appending `?variant=thumbnail` to the existing image URL. Legacy application photos go into `gallery/` and are accessible only through their existing authorized photo route. Public cover and gallery use the new existing-Worker route family `/api/v1/cafes/:cafe/images`. List cover and gallery metadata there or list and create gallery entries at `/images/gallery`. Read a cover at `/images/cover` and a gallery image at `/images/gallery/:id`. Owner and Super Admin paths add `owner/` or `admin/` before `cafes/`. Owner mutations accept a JSON `image` data URL, the current `version` for updates and deletes, and optional `position` for gallery ordering. Private photo PUT takes a JSON `image` and current `If-Match` ETag. Private photo DELETE uses `If-Match`. Approved Super Admins can use the admin-prefixed menu image route.

Migration 0017 adds a D1 object ledger, atomic quota triggers, migration checkpoints, a cover/gallery association table, and an additive exact-size field for new menu media. Existing menu size constraints and legacy counters are retained for legacy rows. Reservations count immediately, including old and new objects during replacement. The ledger releases bytes after successful deletion. Incomplete uploads and failed deletions remain charged until reconciliation. Defaults use decimal units of 10 MB per image, 100 MB per cafe, 8 GB overall, and 80% for warnings. The partnership form has a separate aggregate JSON limit of approximately 13.3 MB to bound memory across 3–4 images. Super Admin can read `GET /api/v1/admin/media/usage` and update `upload_bytes`, `cafe_bytes`, `global_bytes`, or `warning_percent` via PUT. Maximum upload and global settings are capped at their initial safety ceilings.

New R2 uploads check the JPEG, PNG or WebP container, require a matching MIME type, and enforce an 8192-pixel side limit and a 20-megapixel area limit. Images decodes and re-encodes uploads as WebP at up to 1600 pixels for cover/gallery, 1000 for menu and 400 for thumbnails. Output checks enforce dimensions, aspect ratio and no upscaling. The Worker rebuilds the WebP container without EXIF, XMP or other unrecognized chunks and clears the metadata flags. Both variants must pass verification before they are staged. A conversion failure preserves the active image. The byte-for-byte legacy migration keeps its source checksum and does not require Images or consume transformation attempts.

Migration 0018 adds thumbnail relationships and a durable, atomic budget of 4,000 attempts per UTC month. The Worker reserves one attempt before each binding call, including distinct variants and failed calls. Client retries reserve new attempts. Super Admin can see current usage via the existing media usage endpoint. Cloudflare Images Free includes 5,000 unique transformations monthly and rejects new transformations after the allowance. The application counter covers only LiveSpace upload calls. The production account’s active plan and other Images use still require dashboard verification. [Images pricing](https://developers.cloudflare.com/images/pricing/) · [Images binding](https://developers.cloudflare.com/images/optimization/binding/)

The checkpoint's former 0015 migration was renamed to 0017 before deployment. Git history shows a reverted `0015_platform_settings.sql` and `0016_cafe_photos.sql`. Applying 0017 and 0018 after either local schema sequence was tested. Review the recorded production migration names before applying. If any database already records the checkpoint-only `0015_r2_media.sql`, stop and review that history before applying the renamed migration. Use fresh disposable state for local rehearsal. If the historical `cafe_photos` table exists with rows, inventory it and resolve the historical media separately before cutover. The active-branch migration inventory does not copy that reverted table.

R2 Standard includes 10 GB-month, one million Class A and ten million Class B operations monthly. Beyond that Cloudflare publishes $0.015 per GB-month, $4.50 per million Class A and $0.36 per million Class B, with billing-unit rounding and free egress. Uploads use PUT and HEAD. A public cache miss incurs a GET. Independent migration verification reads the destination, and reconciliation listing uses Class A operations. Deletes are free under current R2 pricing. Use the R2 dashboard for account-wide operation usage, daily high-water storage and billing. The app quota only covers ledger-managed objects, so other bucket contents, out-of-band writes, test probes and other workloads still count. Also verify request and CPU headroom under Workers and D1 Free before release. [R2 pricing](https://developers.cloudflare.com/r2/pricing/) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

## Cache and deletion

Each public read checks active metadata and current publication in D1 before looking up bytes in the Cache API. The cache key includes a digest of the immutable object version. Public API URLs are stable and require browser revalidation on each reuse. Conditional requests use strong content ETags and accept weak client validators for GET and HEAD. Private reads only use the authenticated route and bypass shared cache. Old cache keys are purged locally on mutation where supported. Cloudflare Cache API contents and deletion are data-center-local. Because old object versions are unreachable from active pointers, stale entries in other locations cannot be selected after a replacement or deletion. Do not configure an external cache rule that bypasses the Worker on image endpoints. Previously downloaded copies and browser cache copies cannot reliably be withdrawn. [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)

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

### 3. Apply the additive D1 migrations and deploy the bridge with media writes frozen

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

Each copy reserves bytes, verifies the destination against source bytes, and updates the pointer and checkpoint atomically. An interrupted run can be rerun from the start. Already-copied images are independently re-read and verified without another upload. Repeat after fixing failures and reconcile abandoned reservations with media writes frozen. Inventory must match across dry-run and verify. Investigate discrepancies before switching. If verification exits nonzero, stay on the bridge.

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

Repeat API verification with an approved owner and a Super Admin. Save the released Worker version and keep the release pipeline configured with the approved flag values before re-enabling automated deploys. Default checked-in flags intentionally start in legacy mode. Reconcile failed deletions and monitor R2/D1 usage.

### Rollback

Before cleanup or new media mutations, roll back to the bridge, which serves retained D1 bytes while writes remain frozen. D1 migrations 0017 and 0018 stay applied. Keep the R2 bucket and journals so a subsequent migration can resume. The pre-Phase-12 version is only a fallback if it can still resolve all old media sources.

```bash
npx wrangler rollback "$bridge_version" --name livespace --durable-objects-code-update-mode immediate
```

After cleanup or reopening writes, roll back only to an R2-aware version that supports the current metadata and bucket. Freeze image mutations with the deployment command in step 5. App data and images written since cutover must remain intact. If D1 binary recovery is unavoidable, restore the frozen SQL export into a disposable database, extract and verify only applicable legacy media rows, then prepare an independently reviewed selective restore. New objects above the old D1 size limit need an R2-aware version. Do not run a whole-database restore over production, because that would rewind unrelated writes. A backup restore must not resurrect an image that an authorized user deleted after cutover.

## Minimal remote Images integration test

Requires separate approval. Confirm Workers Free, Images Free, current transformation headroom and R2 Standard headroom in the signed-in dashboard. Use an approved isolated Worker or preview and disposable D1 state. Attach only the approved private bucket and restrict writes to the `_test/r2-integration/` prefix with a dedicated test harness. The production image endpoints generate live keys and must not be used as the test harness.

1. Run one redacted JPEG carrying EXIF/XMP and a wide test image through the real binding. Verify decoded bytes, WebP MIME, exact expected dimensions, no upscaling, and absence of EXIF/XMP chunks and flags in both variants.
2. Exercise malformed and truncated images, including a valid container with corrupt compressed pixels. Confirm rejection and no stored output. Simulate a failure after the first transform and check that the old active pointer remains intact.
3. Try one near-10 MB, high-pixel-count fixture, then a controlled concurrent pair. Capture Worker and Durable Object CPU, wall time, outcomes and budget deltas. Gate rollout on memory headroom, clean rejection under load, and verified budget behavior. Delete and verify removal of only the test-prefix objects.

The offline Wrangler run accepted a 9,977,808-byte JPEG and took 2.27 seconds of wall time for upload and both reads. A separate Node benchmark measured 115 ms of process CPU for JSON parsing, base64 decoding and structural checks on the same input, with 183 MiB whole-process peak RSS. The latter includes Node, the test fixture and native runtime overhead. These measurements do not represent deployed Worker CPU or isolate memory. A 10 MB input expands to about 13.3 MB in base64. The current path may retain the request chunks, a contiguous JSON buffer, decoded text and base64 strings, source bytes, and output buffers. A coarse estimate is **60–100 MB of live application data per near-limit request** before runtime overhead, depending on string representation and garbage collection. The provider's decoded pixels are outside the application's isolate. Concurrent near-limit requests can exceed the 128 MB isolate limit. Production remains gated on the remote measurements.

## Local checks

```bash
npm ci
node --test tests/media.test.mjs
```

The focused suite uses a disposable D1 and R2 emulator with test-only sessions and objects. It tests dry-run, copy, repeated copy, verification and separately gated cleanup. The suite uses a sharp-backed contract double for fault injection and the Wrangler offline Images emulator for an HTTP smoke test. Neither verifies the deployed Cloudflare Images service. No production resource is needed for local checks.
