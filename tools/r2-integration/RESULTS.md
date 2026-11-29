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
