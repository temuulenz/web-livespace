# Phase 12 isolated remote Images check

Step 7 ran on 2026-11-29. See [verified results](RESULTS.md). The private Standard bucket `livespace-media` exists in account `9e5256db4932b2064ca5982039f4e121`. The isolated Worker has only the R2, Images and test Durable Object bindings. Its only storage keys are `_test/r2-integration/<UUID>/main.webp` and `thumbnail.webp`. It has no D1 binding. It uses the production optimizer with a test reservation adapter. The isolated Durable Object admits at most 12 distinct requests per deployment lifetime and each admits up to two transformations. Production D1 concurrency and mutation semantics were covered locally. This harness tests the real provider, the shared upload path and R2 round trips.

## After Step 7 receives separate deployment and test approval

Confirm the test Worker name is unused, both plans remain Free, and at least 24 Images transformations are available. Do not use the production Worker URL. The harness denies requests until its test secret is set. Generate an ephemeral secret and keep it out of logs. The caller records request IDs before the request so cleanup can recover even after an isolate aborts.

```bash
export WRANGLER_SEND_METRICS=false
config=tools/r2-integration/wrangler.jsonc
npx wrangler deploy --config "$config"
set +x
umask 077
test_token=$(openssl rand -hex 32)
printf '%s' "$test_token" | npx wrangler secret put TEST_TOKEN --config "$config"
test_origin=https://livespace-r2-integration.YOUR_SUBDOMAIN.workers.dev
printf '%s' "$test_token" | node tools/r2-integration/run.mjs "$test_origin" --remote-testing-approved | tee phase12-r2-test.jsonl
unset test_token
```

Use Bash with `set -o pipefail` to preserve the runner’s exit status. Inspect the report for expected dimensions, MIME, checksums and statuses. Stored bytes are checked for EXIF/XMP chunks and flags. The fixture matrix includes malformed containers, truncated data, corrupt compressed pixels with a valid CRC, an oversize upload, a 19.2 megapixel near-10 MB upload and one overlapping pair. A provider error on corrupt input cannot by itself establish rejection behavior. If the binding surfaces decode failures as temporary errors, investigate the status before approving production.

Record request outcomes, wall time, CPU and resource-limit outcomes from Workers Observability for the entry Worker and Durable Object separately. The runner does not measure deployed peak RSS. The local estimate remains 60–100 MB of live application data per near-limit request, before runtime overhead. A pair can exceed the 128 MB isolate limit. If the pair fails or headroom is unclear, add a single in-flight near-limit upload slot that admits before body parsing, return a retryable response to excess callers, and rehearse it before rollout. Streaming the binding input alone will not remove the JSON and base64 buffers. A future binary-stream endpoint can reduce those copies as a separate API design change.

## Resource envelope for one run

Eleven test requests reach the HTTP Worker and the isolated Durable Object. Two optional authorization probes end at the HTTP Worker. The six success cases, injected partial write, and corrupt-image case consume 15 transformation attempts, 13 Class A PUTs, 25 Class B requests (12 GETs and 13 cleanup HEADs), and seven delete batches. The other three invalid cases fail before Images. Caps for the entire harness lifetime are 24 transformation attempts, 24 PUTs, 48 GET/HEAD operations combined, and 12 delete batches from admitted requests. Cleanup commands below are additional operations. The planned overlapping pair can have up to 10 MB of optimized data live in R2. The conservative ceiling if all admitted runs leave objects is 60 MB. Successful cleanup leaves zero bytes. These are upper bounds, and input bytes are never stored. Expected incremental cost is $0 if the account remains within the Free Images and R2 Standard allowances. [Images pricing](https://developers.cloudflare.com/images/pricing/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/)

## Cleanup after the run

The Worker deletes each request’s outputs and HEAD-checks both keys before it returns. For an interrupted run or failed cleanup, use only recorded UUIDs. Delete the isolated Worker when done. Keep the private bucket.

```bash
config=tools/r2-integration/wrangler.jsonc
jq -r '.id // empty' phase12-r2-test.jsonl | sort -u | while IFS= read -r id; do
  [[ $id =~ ^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$ ]] || exit 1
  for variant in main thumbnail; do
    npx wrangler r2 object delete "livespace-media/_test/r2-integration/$id/$variant.webp" --remote --config "$config" || exit 1
  done
done
npx wrangler delete livespace-r2-integration --config "$config"
```

Confirm the test prefix is empty in the R2 dashboard. The cleanup commands do not touch production D1 or non-test keys.
