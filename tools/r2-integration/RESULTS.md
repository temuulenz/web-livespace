# Phase 12 Step 7 results

**FAIL. Production NO-GO.** The real Images binding rejected the structurally valid PNG with corrupt compressed pixels, but the application mapped the binding error to a temporary `503` instead of the required client error `422`. Nothing was written to R2 for that request. The other ten test cases passed.

The approved suite ran on 2026-11-29 from 15:15:40 to 15:16:07 UTC in the isolated `livespace-r2-integration` Worker. The deployment had Images, private R2, an isolated SQLite Durable Object and a temporary authentication secret. It had no D1 binding. An unauthenticated request before the secret was set and an invalid credential afterward both returned 404.

| Test | Observed result |
|---|---|
| Cover with synthesized EXIF and XMP | 200. Stored WebP at 1600×800 and 400×200. R2 checksum, MIME and absence of EXIF/XMP chunks and flags verified. |
| Menu and thumbnail | 200. Stored WebP at 1000×500 and 400×200. |
| Partial write and recovery | An injected fault returned 409 after the main PUT. Cleanup removed the staged object. The next upload returned both 1×1 variants without upscaling. |
| Malformed and truncated images | 422 for each, with zero transformations and no object writes. |
| Corrupt compressed pixels | 503 after one transformation attempt, with zero object writes. The expected status was 422. |
| 10,000,001-byte input | 413 with zero transformations and no object writes. |
| 9,953,425-byte, 19.2 MP input | 200. Menu and thumbnail were 1000×833 and 400×333. Client wall time was 5.325 s. |
| Two overlapping near-limit requests | Both returned 200 with identical variant geometry. Client wall times were 6.450 and 7.128 s. The harness measured 1.623 and 2.281 s of server-side wall time through variant verification, before final deletion checks. |

Responses accounted for **15 Images transformation attempts** under the hard lifetime cap of 24. From the completed harness paths and the verified partial-write boundary, the workload performed **13 PUTs, 12 GETs, 13 cleanup HEADs, and seven delete batches**. This is operation accounting for the test workload, separate from billed unique transformations. The contemporaneous R2 analytics query returned only bucket and listing actions and did not independently confirm the workload counts.

Cloudflare live tail reported all 11 suite entry invocations as `ok`, with 0–1 ms of entry Worker CPU. GraphQL returned 12 successful entry samples and zero runtime errors in the query window. Sampled entry Worker memory was **2,409,369 bytes p50** and **2,714,861 bytes p99**. No CPU or memory limit failure was observed. Isolated Durable Object CPU and memory samples were unavailable through the queried datasets, so neither entry metric establishes upload-handler peak memory or sustained concurrency headroom. The earlier 60–100 MB estimate for a near-limit request remains an estimate.

The recommended follow-up is to capture the provider’s structured malformed-input error in an isolated test and map only recognized decode errors to 422. Keep unknown provider failures retryable. Establish Durable Object memory headroom before production, or bound large uploads to one in flight per isolate before parsing. Do not treat this two-request observation as a capacity guarantee.

The R2 List Objects API confirmed the test prefix was empty before and after Worker removal. Cloudflare confirmed Worker deletion, then returned code `10007` for its deployment lookup. A namespace listing verified that the isolated Durable Object namespace was removed. Production LiveSpace’s deployment-list response was byte-identical before and after. No production D1 write or migration was issued. The private bucket was retained.

## Step 7.1 focused retest

**PASS. Ready to request approval for Step 8 backup and migration preflight.** The production cutover remains gated separately. The first run above records the original failure.

The diagnostic invocation captured a binding exception with name `Error`, numeric code `9516` and no status. Its message identified an error while decoding the PNG image in the resize stage. Cloudflare documents 9516 as an internal-error family, so the application maps only **numeric 9516 plus the confirmed PNG decoding prefix** to 422. Other exceptions, including generic 9516 and provider response or stream failures, return 503. The maintained upload-size checks return 413. Clients receive generic messages. [Cloudflare Images error documentation](https://developers.cloudflare.com/images/reference/troubleshooting/)

The isolated retest used `_test/r2-integration/step71-fe5a120d/` on 2026-11-29. The diagnostic ran before the fix. The focused retest ran from 15:24:17 to 15:24:32 UTC after redeploying only the isolated Worker with the same test admission ledger.

| Case | Observed result |
|---|---|
| Real binding, corrupt compressed PNG | 422 in 405 ms client wall time, one transform attempt and zero R2 operations |
| Simulated provider outage, same 9516 family | 503 in 114 ms, one reservation, no Cloudflare Images call and zero R2 operations |
| Concurrent 9,953,425-byte, 19.2 MP uploads | One 200 in 6.439 s, one 503 `media_upload_busy` with `Retry-After: 2` in 4.582 s. The refused request had no reservation or R2 operations. |
| Near-limit recovery | 200 in 4.295 s. Both successful requests returned 1000×833 and 400×333 WebP variants and verified R2 reads and subsequent deletion. |

There were seven attempt reservations, including one simulated provider fault and the initial diagnostic. Six reached the actual binding. The accepted requests accounted for four R2 PUTs, four GETs, four cleanup HEADs and two delete batches. The R2 prefix verification lists are additional read-only operations. These workload counts are separate from billed unique transformations. No runtime limit failure was observed in the responses. Analytics returned no entry Worker or Durable Object samples for this retest window. The recorded times are wall time, not CPU time.

### Memory safety

The prior path retained transport chunks, concatenated them into a complete byte array, then decoded that array to text. Canonical validation also encoded the entire decoded image back to base64, and raster inspection copied the source buffer. The new path decodes bounded chunks to UTF-8 incrementally, checks canonical base64 padding bits, reuses existing Buffer inputs for inspection and skips output assembly copies for clean WebP when possible. A single upload slot per isolate covers parsing, transformation and storage. Rejection occurs before the application reads the competing body, and upload-body reads have a 60-second timeout. Local tests verified that a blocked stream was canceled without being read, the slot released after a failure, a split UTF-8 sequence parsed correctly, and oversized input returned 413. All 13 focused tests passed.

A conservative per-slot payload model allows 80 MB for up to three full UTF-16 representations of the roughly 13.34 MB encoded input, 13.34 MB for a transport chunk, about 10 MB of decoded source bytes, and up to 12 MB for bounded output buffering and sanitization. That totals roughly **116 MB** of modeled payload data before runtime overhead or unrelated work. It is a sizing estimate, not a measured peak or a guarantee about V8 allocation. Bounding admission prevents two requests from simultaneously building those media buffers in one isolate. The 10 MB input limit remains in place.

After the retest, Cloudflare confirmed Worker removal. Deployment lookup returned `10007`, namespace lookup confirmed the isolated Durable Object was gone, and an R2 List Objects query returned an empty test prefix. Production deployment records matched byte for byte before and after. No production D1 writes, migrations, plan changes, or production deployment occurred. Step 8 still requires separate approval and must account for the historical production `cafe_photos` inventory.
