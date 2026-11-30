# Phase 12 isolated remote Images check

Step 7 and the focused Step 7.1 retest ran on 2026-11-29. See [verified results](RESULTS.md). The private Standard bucket `livespace-media` exists in account `9e5256db4932b2064ca5982039f4e121`. The isolated Worker has only the R2, Images and test Durable Object bindings. Its only storage keys are `_test/r2-integration/step71-fe5a120d/<UUID>/main.webp` and `thumbnail.webp`. It has no D1 binding. It uses the production optimizer with a test reservation adapter. The isolated Durable Object admits at most six distinct requests per deployment lifetime and each admits up to two transformations. Production D1 concurrency and mutation semantics were covered locally. This harness tests the real provider, the shared upload path and R2 round trips.

## Re-running after separate deployment and test approval

Confirm the test Worker name is unused, both plans remain Free, and at least 12 Images transformation attempts are available. Do not use the production Worker URL. The harness denies requests until its test secret is set. Generate an ephemeral secret and keep it out of logs. The caller records request IDs before the request so cleanup can recover even after an isolate aborts.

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

Use Bash with `set -o pipefail` to preserve the runner’s exit status. Inspect the report for expected dimensions, MIME, checksums and statuses. Stored bytes are checked for EXIF/XMP chunks and flags. The current focused runner tests corrupt compressed pixels with a valid CRC, an injected provider fault, an overlapping pair of 19.2 megapixel near-10 MB uploads, and a recovery upload. A provider error on corrupt input cannot by itself establish rejection behavior. If the binding surfaces decode failures as temporary errors, investigate the status before approving production.

Record request outcomes, wall time, CPU and resource-limit outcomes from Workers Observability for the entry Worker and Durable Object separately. The runner does not measure deployed peak RSS. The shared media guard admits one upload per isolate before application body parsing. It returns a retryable 503 to excess callers. The conservative sizing model for a single request is documented in [verified results](RESULTS.md). Streaming the binding input alone does not remove JSON and base64 buffering. A future binary-stream endpoint can reduce those copies as a separate API design change.

## Resource envelope for one run

The current runner sends five requests and expects four admissions, six reservations (one for the injected test fault), four PUTs, four GETs, four HEADs and two delete batches. The separate diagnostic request used in Step 7.1 consumed one additional transformation. The permanent harness envelope is at most 12 attempts, 12 PUTs, 24 GET/HEAD calls combined, six delete batches and 30 MB if every admitted request leaves its full outputs behind. Expected incremental cost is $0 if the account remains within the Free Images and R2 Standard allowances. [Images pricing](https://developers.cloudflare.com/images/pricing/) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/)

## Cleanup after the run

The Worker deletes each request’s outputs and HEAD-checks both keys before it returns. For an interrupted run or failed cleanup, use only recorded UUIDs. Delete the isolated Worker when done. Keep the private bucket.

```bash
config=tools/r2-integration/wrangler.jsonc
jq -r '.id // empty' phase12-r2-test.jsonl | sort -u | while IFS= read -r id; do
  [[ $id =~ ^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$ ]] || exit 1
  for variant in main thumbnail; do
    npx wrangler r2 object delete "livespace-media/_test/r2-integration/step71-fe5a120d/$id/$variant.webp" --remote --config "$config" || exit 1
  done
done
npx wrangler delete livespace-r2-integration --config "$config"
```

Confirm the test prefix is empty in the R2 dashboard. The cleanup commands do not touch production D1 or non-test keys.
