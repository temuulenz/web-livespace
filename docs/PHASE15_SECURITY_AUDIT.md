# Phase 15.1 Security audit and threat model

The Phase 15.1 audit covers Node/SQLite and Cloudflare at `3e6a9d7`. The [Phase 15.2 implementation record](#phase-152-authentication-and-session-security) tracks fixes to Node request handling and authentication. Cloudflare shared quota protection is scheduled for Phase 15.4. Production readiness remains subject to the [release gates](#production-and-recovery-gates).

## Threat model

The browser and sensor fleet are untrusted clients. A browser session crosses from the public site into customer, owner or admin operations. Owner authority is scoped to a café and can change while work is in flight. Super Admin uses a separately bound identity. Sensor bearer credentials authorize a device, café and data source. Behind those boundaries, SQLite/D1 holds authoritative records and receipts, private R2 holds media, and Durable Objects, SSE and caches distribute derived state. Deployment credentials, backups, and the release pipeline form a separate operator boundary.

| Actor or entry point | Assets and realistic abuse | Existing controls and residual risk |
|---|---|---|
| Anonymous visitor using HTTP/API or public realtime | Shared quotas and service availability. Public query and subscription traffic competes with ingestion. Application submission can consume storage and image processing. | Active-café checks, some rate limits, body caps, R2 budgets and quota backoff. Account-wide protection is incomplete. See LS-151-02 and LS-151-07. |
| Registered customer | Account and review integrity, other tenants' records, claim-based café ownership. | Hash-backed sessions, author/tenant checks, same-origin restrictions, one-time claims. A disclosed unused claim remains valid until consumed or invalidated. See LS-151-06. |
| Café owner | Other cafés' reports, photos, menu/inventory and business history. Abuse includes crossing tenant IDs or racing a transfer. | Café ownership checks, write-time assertions, private no-shared-cache paths. Recheck sensitive asynchronous reads where authority can change. See LS-151-08. |
| Administrator or compromised privileged credentials | Account PII, device credentials, published cafés and history. A compromised authorized account can perform actions assigned to its role. | Stable-ID Super Admin, recent password confirmation for user management, audit rows, session expiry/version invalidation. Public login is still password-only. See LS-151-04. |
| Compromised sensor device or bearer | Occupancy/noise integrity, historical diagnostics, replay state and quota. Valid credentials can submit false readings for the assigned device. | Hashed tokens, role-gated issuance, revocation and assignment rechecks, JSON whitelists, real/test separation. V1 ACK follows durable commit, with replay receipts keyed by device and message. Legacy HTTP has a separate batch cost. See LS-151-07. |
| Malicious upload | Decoder resources, private applicant photos, object storage and public media integrity. | MIME and raster checks, dimension/output limits, metadata stripping, admission and quota reservation, object version checks, private bucket. Anonymous intake still shares resources with business media. See LS-151-02 and LS-151-08. |
| Unauthorized WebSocket or slow realtime client | Tenant diagnostics, socket slots, memory and shared quota. An Origin header identifies a browser context and is not client identity. | Browser scope/session/ownership gates, tenant checks before refresh and private delivery, WSS and separate sensor tokens. Node SSE has connection caps and Cloudflare rooms have per-room caps. See LS-151-02, LS-151-05 and LS-151-07. |
| Operator, tooling or compromised backup/deployment credentials | Users, sessions, claims, sensor receipts, media and service recovery. An older restore can lose an acknowledged receipt; mismatched D1 and R2 can break access or delivery. | Restricted export and R2 rollback runbooks, pinned bindings and additive migrations. Confirm active controls and rehearse coordinated recovery. See LS-151-09, LS-151-10 and the [release gates](#production-and-recovery-gates). |

Public telemetry is aggregate observation data. Raw audio/video, identities and personal diagnostics sit outside the public and sensor wire contracts. Applicant contact details, photographs, account data and device diagnostics require the existing role and visibility checks. Geolocation is browser-permission gated, and map tile requests cross an external-provider boundary. Retain the existing GPS and map behavior and check the location/privacy contract if map routing or analytics changes. [Sensor protocol](SENSOR_PROTOCOL.md) · [Map configuration](../js/map-config.js) · [Location UI](../js/features/home/nearby.js#L185)

## Existing controls and verification

- **Accounts and roles.** Both runtimes use salted scrypt with bounded stored parameters and constant-time digest comparison. Session tokens and device bearers are stored as hashes. Sessions are checked against expiry, disabled status and auth version. Checked-in trial registration flags are off. Account creation rejects client-supplied privileges, and shared user management applies stable-ID Super Admin and recent-auth rules to protected writes. [Node auth](../server/lib/auth.mjs) · [Worker auth](../cloudflare/core.mjs) · [Account policy](../server/services/user-access.mjs) · [Trial flags](../wrangler.jsonc)
- **Tenant and request handling.** Reviewed representative customer, owner, admin and Super Admin paths, including claims, private media, reports, menus/inventory, and device management. Bound values and fixed or allowlisted SQL structures are used on reviewed paths. Shared write assertions cover asynchronous session and ownership changes for protected business writes. JSON object/body limits, same-origin checks on browser writes, SameSite cookies, CSP, frame restrictions and static allowlists provide layered protection. The reviewed browser map loader pins version and integrity digests. The bounded review found no general authorization bypass or SQL injection, and identified the specific gaps below. [Write assertions](../shared/business/write-authorization.mjs) · [Node HTTP](../server/lib/http.mjs) · [Worker request dispatch](../cloudflare/worker.mjs) · [Browser asset loader](../js/map-gl.js#L26)
- **Media and telemetry.** Private application photos are checked against current ownership before response and bypass the shared media cache. Public media is gated on active café/object state. Uploads pass bounded reading, image checks, authorization and quota controls, then staged R2 activation. Android v1 validates identity/source, uses durable receipt checks and commits before ACK. Its latest/live projection, original ACK timestamps and simulation tags remain protected. [Application photos](../cloudflare/partner.mjs#L126) · [Image optimization](../cloudflare/media-optimization.mjs) · [Media delivery](../cloudflare/media.mjs#L59) · [Sensor gateway](../cloudflare/sensors.mjs#L57)
- **Bounded checks.** The 23 existing focused tests passed from an isolated snapshot with disposable data. They cover account roles, recent auth, mutation-time authorization, owner claims, HTTP validation and headers, browser-room client recovery, and a Node backup/restore. The Phase 14 record supplies the prior Cloudflare, browser, media, durable ACK and replay regression evidence. No active vulnerability reproduction was needed for the source findings below. A name-only credential-pattern scan returned zero matches for the selected private-key, GitHub and AWS patterns in tracked text. It says nothing about ignored files, remote secrets, other formats or credential reuse. Node's unexpected HTTP logging emits a request ID and category. Production log access, retention and scrubbing remain unverified. [Focused test files](../tests) · [Phase 14 verification](D1_OPTIMIZATION_REPORT.md#final-local-regression-results) · [Node request logging](../server/app.mjs#L68)

## Findings

Severity reflects impact and prerequisites in LiveSpace. **Confirmed** means source or lockfile evidence establishes the gap. **Conditional** means the production effect depends on exposure, timing or configuration. No Critical finding was established in this scope.

### LS-151-01 — High — Node request parsing outside the error boundary

**Implemented locally in Phase 15.2.** **Confirmed error-handling gap.** `createApp.handle` parses the request URL and constructs its context before its error handler. An exception there rejects an async HTTP listener. With a public Node listener and the default Node rejection policy, an accepted request that causes parsing to throw can terminate the process, interrupting HTTP, SSE and sensor connections. Node's parser and a reverse proxy can reject malformed requests earlier, and the normal Node bind address is loopback. Direct production reachability remains unverified. Put request setup inside the guarded boundary and return a sanitized client error for invalid request targets. Require a focused request-validation test that checks process survival and a subsequent healthy request. **Approval** backend scope. Proxy exposure or service configuration changes are separate. [Node handler](../server/app.mjs#L46) · [Node rejection defaults](https://nodejs.org/api/cli.html#--unhandled-rejectionsmode)

### LS-151-02 — High — Shared Cloudflare quotas have incomplete admission coverage

**Partially mitigated in Phase 15.4. Overall High finding remains open.** **Confirmed code gap.** `handle` leaves public readiness uncached, supports public history with varied range keys, and dispatches browser upgrades with an isolate-local limit before room checks. `AppBackend.fetch` caches eligible GETs but has no account-wide budget. `partner` permits anonymous app intake with an IP bucket and can use Images and R2. Sustained traffic from anonymous or distributed clients can compete for the same D1, Worker, DO and Images quotas as legitimate writes, reads and ACKs. A privileged session can also repeat the exact overview scan. Production thresholds and impact remain unverified. Existing limits include public caching, bounded inputs, per-room socket caps, app media quotas and quota backoff. First meter endpoint costs and add narrowly scoped admission controls to costly public or privileged paths without weakening authorization or exact responses. Test caching and rate-limit behavior, legitimate polling/reconnect, quota isolation and durable ACK under injected exhaustion. **Approval** backend controls in a later phase. Shared quota storage, route/WAF changes, bindings and account changes require separate approval. [Worker dispatch and limits](../cloudflare/worker.mjs#L35) · [AppBackend cache](../cloudflare/worker.mjs#L307) · [Application intake](../cloudflare/partner.mjs#L14)

### LS-151-03 — Medium — Toast messages interpret untrusted text as HTML

**Confirmed unsafe rendering.** `toast` assigns caller text to `innerHTML`. `GoingFlow.confirm` supplies a café name, which can originate from a partnership application accepted for publication. The sign-in modal also supplies the account display name. If markup reaches a published name and a visitor confirms that café's visit flow, the message can render attacker-controlled markup in the site's origin. Existing publication review, text-length validation and CSP reduce exposure. Script execution under the deployed CSP was not established. Use text nodes for message text and construct the trusted icon separately. Review callers for any intentional HTML. Require DOM tests asserting literal rendering and normal account/café flows on the unchanged layout. **Approval** explicit frontend approval. No Android, schema or infrastructure change is needed for the text fix. [Toast sink](../js/components/feedback.js#L49) · [Public caller](../js/features/going/going.js#L36) · [Applicant name validation](../shared/partnership.mjs#L10) · [Worker CSP](../cloudflare/security.mjs)

### LS-151-04 — Medium — Login throttles only by source and has asymmetric work

**Mitigated locally in Phase 15.2.** **Confirmed control gap.** Node `auth.register` and Cloudflare `handle` apply a login budget per IP. Neither adds a normalized account-level budget. Unknown or disabled users skip scrypt while an existing enabled account with a well-formed password goes through verification. Distributed retries or credential reuse can put a single account at risk, and response work differs in a way that could aid account discovery. No timing distinction was measured across the network. Common error text, scrypt, session expiry, admin re-authentication and version invalidation are useful mitigations. Add bounded account plus source throttling that avoids easy account lockout. Consider calibrated dummy verification only after admission and CPU review. Test normalized identity, varying sources, unknown/disabled responses, legitimate retries, and re-auth/session-version races. **Approval** backend changes later. Persisted/shared quotas, MFA or an external identity service require separate architecture and any relevant frontend/infrastructure approval. [Node login](../server/routes/auth.mjs#L38) · [Worker login](../cloudflare/worker.mjs#L159)

### LS-151-05 — Medium — Node SSE lacks a per-stream backlog limit

**Confirmed code gap.** `createRealtimeHub` writes heartbeats and events without handling backpressure or capping buffered bytes. A slow or stalled reader during sustained broadcasts can increase Node memory, despite caps on the number of sockets. The close handler releases slots, and frontend polling provides a recovery path. Add bounded per-stream backpressure handling with prompt cleanup and preserve healthy subscriber delivery. Use a synthetic writable response that signals backpressure and check release of the slot, normal heartbeat and existing fallback. **Approval** backend only if the SSE contract remains stable. Client changes require frontend approval. [Node SSE hub](../server/lib/realtime.mjs#L8)

### LS-151-06 — Medium — Unused application claims have no age limit

**Confirmed policy gap.** Node `register.findByToken` and Cloudflare `partner` look up a hashed claim without a time predicate. The signed-in claim path remains available independently of owner self-registration. A stolen unused claim for an unowned café can transfer ownership and access to associated application material even after a long delay. Tokens are randomized, returned once, stored hashed and consumed atomically under an unowned check. Approve a maximum claim age using existing timestamps if semantics permit, plus an operator reissue process and explicit handling of old pending claims. Verify expiry boundaries, one-time concurrent claim, revoked/disclosed token recovery, and trial registration compatibility. **Approval** product decision for claim lifetime. Schema or UI changes require separate approval. [Node claims](../server/routes/partner.mjs#L48) · [Cloudflare claims](../cloudflare/partner.mjs#L58)

### LS-151-07 — Medium — Sensor transport and quota controls are asymmetric

**Confirmed implementation differences, conditional exploitation.** Node `upgrade` derives its IP from the first forwarded address when proxy trust is enabled, while `createApp.handle` uses the right-most address. In an append-mode or incorrectly exposed proxy configuration, upgrade throttling may use a client-supplied value. The checked-in example requires a private origin and trusted header replacement. Separately, `ingest` in both runtimes limits legacy HTTP requests while accepting a bounded batch per request, so accepted-row cost can exceed v1 frame cost for an enabled device. Device credentials, strict assignment/source checks, size caps, revocation, and durable v1 receipts contain impact. Use one trusted proxy policy and review a record-weighted intake budget that preserves supported legacy batches and addresses reconnect bursts. Require proxy-chain parity, WSS, revocation/assignment, legacy batch, replay and durable ACK regression coverage. **Approval** backend hardening later. Proxy changes or different legacy limits require operating/API approval. Android, retention and wire changes require separate approval. [Node upgrade](../server/lib/sensor-gateway.mjs#L40) · [Node HTTP context](../server/app.mjs#L48) · [Legacy Node ingestion](../server/routes/ingest.mjs#L22) · [Legacy Cloudflare ingestion](../cloudflare/ingest.mjs)

### LS-151-08 — Medium — Media revocation coverage differs across read paths

**Conditional confidentiality risk.** `cafeMediaRoute` and `historicalCafeMediaRoute` authorize before asynchronous descriptor/storage work. `partner.authorizedPhoto` repeats session and ownership checks after loading the main application photo, while the alternate thumbnail check occurs before `deliverMedia` obtains the object. A previously authorized request already in flight during a transfer, logout, or unpublication may finish under the earlier decision. No standing cross-tenant read was confirmed. Tenant-scoped object selection, private R2 and private cache bypass already limit exposure. Confirm the intended in-flight revocation guarantee and align checks just before response creation where delayed storage creates a material window. Bytes already sent cannot be withdrawn. Require stepped fake-storage tests for transfer, logout, publication changes, private conditional GET/HEAD, and equivalent bridge/R2 behavior. **Approval** backend if response contracts stay stable. R2 binding, public URL or storage changes require separate approval. [Café media](../cloudflare/cafe-media.mjs#L8) · [Historical gallery](../cloudflare/historical-cafe-media.mjs#L9) · [Private application media](../cloudflare/partner.mjs#L174)

### LS-151-09 — Medium — Development transitive WebSocket advisory

**Partially mitigated in Phase 15.7.** See the [dependency audit and bundled-code limitation](#phase-157-dependency-and-configuration-security).

**Confirmed dependency finding.** The lockfile resolves `wrangler 4.162.0 → miniflare → ws 8.21.0`. Full npm audit reported three high entries along this single advisory chain. The published advisory rates the underlying dependency High. LiveSpace's assessed impact is Medium for development/CI availability and depends on exposure of the emulator to an untrusted peer. The runtime-only audit reported zero advisories, and direct runtime `ws` is the patched 8.23.0. Keep emulation private and choose a compatible patched development resolution, with an upstream update preferred. Validate a clean lockfile install, both audit scopes, local Worker and R2 emulation, and browser/sensor regressions. **Approval** dependency/lockfile changes in a separate phase. CI exposure or infrastructure changes also require approval. [Lockfile](../package-lock.json#L1333) · [Upstream advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)

### LS-151-10 — Medium — The Node administrator CLI takes passwords in arguments

**The Node CLI is fixed locally in Phase 15.2.** **Confirmed operator exposure.** `server/create-admin.mjs` reads a password from `process.argv`. Running the documented CLI with a real credential can expose it through shell history, process inspection or automation logs available to another local principal. The CLI persists a hash and does not intentionally print the password. Use the existing operator secret-handling conventions to add protected input and migrate the documented invocation. Verify fake-secret redaction, duplicate handling, minimum password checks and unchanged authorization/bootstrap behavior. **Approval** operator tooling change in a later phase. Production credential rotation and session revocation are separately authorized actions. [Node administrator CLI](../server/create-admin.mjs) · [Super Admin provisioning](SUPER_ADMIN.md)

## Production and recovery gates

Track the outstanding Phase 13.5 and Phase 14 gates in the existing [rollout checklist](D1_OPTIMIZATION_REPORT.md#proposed-production-rollout-checklist). Production checks remain pending approval.

- Verify actual D1 size, write/read quotas and growth. Set alerts and ownership before the 400 MB planning threshold. Keep the exact admin count, limit operational polling and preserve all replay receipts. Rehearse recovery for measurements, devices and receipts together, including post-backup acknowledged writes and replay conflicts. [Pilot conditions](FREE_TIER_CAPACITY.md#phase-147-pilot-release-conditions) · [Receipt lifetime](D1_OPTIMIZATION_REPORT.md#replay-lifetime-and-cleanup-eligibility)
- Reconcile the production ledger and pending `0020` with the historical R2 migration names, current bindings and private bucket. Verify encrypted, access-restricted D1 and R2 backups, integrity and foreign keys on an isolated restore, R2 object/reference coverage, a usable rollback version and ownership of incident recovery. The public asset snapshot script covers frontend recovery only. Confirm the target before seeking separate production access or mutation approval. [Phase 13.5 rollout](CLOUDFLARE_DEPLOYMENT.md#phase-135-trial-configuration-and-templates) · [R2 rollback](R2_MEDIA_RUNBOOK.md#rollback)
- Check external automatic deployment settings and existing security configuration, TLS/proxy policy and security headers, including edge HTTPS enforcement. Review dashboard access, log permissions/redaction and credential rotation procedures. Perform approved authenticated smoke tests for roles, tenant isolation, R2 delivery and conditional responses. Confirm physical Android WSS, accepted/duplicate ACK and reconnect recovery with existing telemetry. Repository CI is manual verification and does not establish the external deploy setting. [Manual workflow](../.github/workflows/backend-verification.yml) · [Sensor protocol](SENSOR_PROTOCOL.md)

## Phase 15 implementation proposal

| Phase | Priority and scope | Verification and approval gates |
|---|---|---|
| 15.1 | Completed locally. Document threat model and original findings. | See the [original findings](#findings). |
| 15.2 | Completed locally. Guard Node request parsing, harden login in both runtimes, verify session controls and protect administrator password input. | See the [Phase 15.2 implementation record](#phase-152-authentication-and-session-security). |
| 15.3 | Completed locally. Review Node and Cloudflare permissions, close confirmed tenant isolation and revocation gaps. | See the [Phase 15.3 implementation record](#phase-153-role-and-permission-security). SSE backpressure and the development dependency advisory remain separately pending. |
| 15.4 | Local application admission and metering implemented. Production-wide enforcement remains open. | See the [Phase 15.4 implementation record](#phase-154-api-validation-and-shared-quota-security). Dashboard, WAF and durable shared admission require separate approval. |
| 15.5 | **P1, implemented locally.** Sensor connection authorization, bounded queued work, lease ownership and replay integrity. | Node and Workerd sensor regressions, D1 write budget and Chromium. Physical Android remains a release gate. Legacy rate policy needs separate approval. |
| 15.6 | **P1, implemented locally.** Recheck publication, resource version and private authorization at media delivery. | See [Phase 15.6 R2 media security and privacy](#phase-156-r2-media-security-and-privacy). The frontend toast finding, LS-151-03, still needs explicit approval. |
| 15.7 | **P1, implemented locally.** Audit dependencies, credentials, build and deployment configuration. Patch the external emulator WebSocket dependency. | See [Phase 15.7](#phase-157-dependency-and-configuration-security). Bundled tooling exposure remains documented. |
| 15.8 | **Completed locally.** Rehearse D1 and R2 restore, migration 0020 and durable replay. | See [Phase 15.8](#phase-158-backup-and-disaster-recovery). Production inventory, checkpoint/access approval and retained rollback version remain release gates. |
| 15.9 | Final local verification and release-readiness assessment. | See the [consolidated result](#phase-159-final-security-and-reliability-verification). Production sign-off is separate. |

The original Phase 15.1 audit changed documentation only. Each subsequent implementation phase requires its own approval.

## Phase 15.2 authentication and session security

### Findings addressed

| Finding | Before | After |
|---|---|---|
| LS-151-01 | The synchronous URL constructor ran before the HTTP request handler's `try`. A parse exception became a rejection from the async listener. Node's default handling can terminate the process when that rejection is unhandled. Route parameter decoding produced a generic 500, and the default oversized body handler destroyed the connection before sending its intended 413. | Request setup is guarded and the WHATWG parser's failure result returns a sanitized 400 with the existing request ID and headers. Invalid route parameter encoding and invalid UTF-8 JSON also return 400. Oversized bodies receive 413 with a closed connection at the same byte limits. Incomplete bodies end without parsing partial data or attempting a response on a destroyed socket. [Node request handler](../server/app.mjs#L46) · [Node HTTP helpers](../server/lib/http.mjs) · [Node WHATWG URL API](https://nodejs.org/api/url.html#urlparseinput-base) · [Unhandled rejection defaults](https://nodejs.org/api/cli.html#--unhandled-rejectionsmode) |
| LS-151-04 | Login used the existing source limit, and unknown or disabled accounts skipped scrypt. | Both runtimes use one verifier and retain the existing 20-per-source, 15-minute limit. After normalizing and hashing the submitted account identifier, the verifier admits up to 30 attempts per account in a 30-second window and four simultaneous login checks per process or isolate. The account table has a 4,096-entry cap. Unknown and disabled accounts perform one dummy scrypt verification with compatible lengths and cost. The failure contract remains the same within each runtime, without account information or a session cookie. Cloudflare now sends a generic 500 for unexpected exceptions while preserving typed API errors and quota responses. [Shared login verifier](../server/services/login-security.mjs) · [Node login](../server/routes/auth.mjs#L39) · [Cloudflare login](../cloudflare/worker.mjs#L161) · [Cloudflare errors](../cloudflare/core.mjs#L16) |
| LS-151-10 | The Node administrator command took a password as a positional argument, which exposed it to process listings and shell history. | The command accepts `EMAIL` and optional `--name NAME`. It reads the password at a hidden terminal prompt, or reads a single line using explicit `--password-stdin` for automation. The legacy positional invocation fails with usage help without echoing its arguments. Setup output is generic, and account provisioning continues to respect the existing Super Admin rules. [Administrator command](../server/create-admin.mjs) · [Hidden prompt](../server/lib/operator-password.mjs) · [Local setup](../README.md#development) |

A saturated login budget can temporarily return 429 to a legitimate user. Budget state is local and resets on process or isolate restart. Dummy work reduces the normal lookup-versus-hash timing distinction. Network timing, malformed legacy stored hashes, and production CPU or RPC cost can still differ. Recheck resource cost and user-visible rejection rates before release. Distributed protections that need durable state or account-level infrastructure have their own approval gate.

### Session and account compatibility

Focused checks verified scrypt parameter validation, local HTTP and HTTPS cookie attributes, random session token rotation on login, hash-only session storage and revocation of the current token at logout. Existing separately issued sessions remain valid until their normal expiry or revocation. Both runtimes reject expired, disabled, or deleted users. Existing role/password changes still invalidate sessions through the auth-version checks. Cross-origin browser writes with an authenticated cookie still return 403. Same-origin browser requests and existing non-browser clients continue to work. No password policy for existing accounts, session lifetime, database schema or cookie contract changed.

Trial registration remains disabled in the checked-in configuration. Administrator-created users, opt-in owner registration, tenant assignment and one-time claims remain compatible. Concurrent claim tests still allow one winner. **LS-151-06 remains open.** Changing the claim lifetime or reissue policy requires a product decision about existing unused claims. MFA, new identity providers, changes to session lifetime, forced credential changes and production credential rotations require separate approval.

### Verification

| Check | Local result |
|---|---|
| Focused Node authorization and HTTP checks | 25 passed. Included the injected URL parser failure, malformed route and JSON encoding, oversized and interrupted bodies, login privacy/rate limits, cookie attributes, concurrent claims, recent auth and changed roles. The five new checks also passed a focused rerun after a test-only stream synchronization adjustment. |
| Node server, admin and sensor compatibility | 31 passed, including trial registration, GPS, private application photos, legacy HTTP, durable ACK and replay. |
| Complete Cloudflare regression | 36 passed in one run, including a new login/session parity check and the existing rollout, realtime, media fallback, ACK and replay cases. |
| Complete Chromium E2E | 19 passed in one run. |
| CLI terminal and repository integrity | A disposable pseudo-terminal run confirmed the hidden prompt did not echo its synthetic credential. Stdin provisioning and legacy argv rejection also passed. Diff, linked documents, protected paths and the original and Android checkout checks passed. |

The URL failure was confirmed by inspecting the pre-change exception boundary and exercising the parser's failure result against the patched listener. No pre-fix crash test or production check was required. The suites used disposable database state and the existing installed dependencies. HTTPS cookie behavior was verified using the same issuance code in a synthetic HTTPS request, with local HTTP parity covered by Workerd.

### Scope and remaining release gates

LS-151-02 remains scheduled for **Phase 15.4**. SSE backpressure and the development dependency advisory remain open. Other findings retain their existing approval gates for frontend changes, sensor transport or Android work, media rules, schemas and infrastructure. The Phase 15.3 record follows.

Changed-file inventory

| Area | Files |
|---|---|
| Node request handling | `server/app.mjs`, `server/lib/http.mjs`, `server/routes/admin.mjs`, `server/routes/owner.mjs` |
| Authentication | `server/services/login-security.mjs`, `server/routes/auth.mjs`, `cloudflare/worker.mjs`, `cloudflare/core.mjs` |
| Operator setup | `server/create-admin.mjs`, `server/index.mjs`, `server/lib/operator-password.mjs`, `scripts/bootstrap-super-admin.mjs` |
| Tests | `tests/phase152-auth.test.mjs`, `tests/cloudflare.mjs` |
| Documentation | `README.md`, `docs/README.md`, `docs/PHASE15_SECURITY_AUDIT.md`, `docs/SENSOR_BACKEND.md`, `docs/SENSOR_DEMO.md`, `docs/SENSOR_PROTOCOL.md` |

The branch retains the original `3e6a9d7` history and inherited audit. Frontend, Android source, Sunny Day GPS data, migrations, lockfile, bindings and deployment configuration match their starting state. The alternate Phase 14 checkout remains clean. Production login timing, live quota effects, transport settings and automatic deployments remain unverified. The existing [production and recovery gates](#production-and-recovery-gates) still apply.

## Phase 15.3 role and permission security

### Confirmed authorization gaps

| Finding | What changed | Scope and remaining limits |
|---|---|---|
| LS-151-08 | Private owner menu images, Cloudflare café media and historical photos, and Cloudflare application thumbnails could finish an asynchronous storage read on outdated permissions. They now check current authorization before returning bytes or a private conditional response. Node also checks the current product image reference. Existing initial checks still bind each nested ID to its café. | Private R2 bypasses shared caches. Public media publication checks still run at the existing boundary before cache access. Changing the semantics of an already authorized public download during unpublication requires a separate decision. [Node menu route](../server/routes/menu.mjs) · [Cloudflare media delivery](../cloudflare/media.mjs) · [Application thumbs](../cloudflare/partner.mjs) |
| LS-153-01 | Cloudflare BrowserRoom checked café ownership and session in separate reads. A private bootstrap also built its snapshot after the last authorization check. It now resolves café and actor together and rechecks private access after bootstrap data is ready. | Ongoing private deliveries retain per-recipient checks. Public cache reuse, 500 ms coalescing, snapshot serialization reuse and the empty-room fast path remain in place. [BrowserRoom](../cloudflare/browser-rooms.mjs) |
| LS-153-02 | Private Cloudflare sensor history could finish a pending cache fill after access changed. Authorization still precedes every cache lookup and now repeats before returning a pending private result. | Resolved cache entries use the existing per-request checks without another lookup. Public and private history keys remain separate. The protected owner-only hourly report already rechecked after its read. [History routes](../cloudflare/worker.mjs) |
| LS-153-03 | Template routes authorized when they entered, then performed asynchronous body and store reads before mutating. Both runtimes now recheck administrator access immediately before the logical template write. | Session storage and template KV or file operations do not share a transaction. The check covers revocation through preparation. Storage architecture changes require separate approval. [Template store](../server/services/templates.mjs) · [Node](../server/routes/templates.mjs) · [Cloudflare](../cloudflare/templates.mjs) |

The review preserved administrator access to cross-café menus and existing operations. Owner reports, owner settings, inventory and promotions remain ownership-scoped. The matrix now documents those differences, direct media and sensor access, and the transport-specific realtime behavior. No standing cross-café bypass was established across the reviewed nested menu, promotion, inventory, history, visualizations, partnership or account routes. One-time claim atomicity remains in place. Claim expiry and reissue are product decisions. [Permission matrix](PHASE11_PERMISSION_MATRIX.md) · [Phase 13.5 contract](PHASE11_API_CONTRACT.md#phase-135-backend-contract)

### Verification

The shared HTTP matrix passed in Node and local Workerd with two independently owned cafés, a customer, an administrator and anonymous requests. It checked intended administrator menu access, protected administrator and visualization operations, owner reports, private history, nested category/product/variant scope, and no inventory row or product change after rejection. Existing suites additionally exercised Super Admin restrictions, concurrent claims, media access, session revocation, public/private realtime separation and reconnect after revocation.

| Check | Result |
|---|---|
| Focused Node and R2/Images | All 50 distinct checks passed. The first run had one environment failure because an existing media test uses a historical Git revision absent from the disposable snapshot. The complete 16-check media rerun passed after supplying read-only Git history. |
| Complete local Cloudflare regression | 37 passed in one run. |
| Complete Chromium E2E | 19 passed in one run. |
| Repository integrity | Scope, tested file parity, protected paths, documentation links and `git diff --check` passed. |

The controlled private-media tests verified that a transfer during storage work withholds the response and preserves the stored image. The template store test verified that revocation during preparation produces no write. Production role changes, provider behavior and latency are outside the local evidence.

### Scope and deferred work

| Area | Files touched in Phase 15.3 |
|---|---|
| Cloudflare private media | `cloudflare/cafe-media.mjs`, `historical-cafe-media.mjs`, `media.mjs`, `menu.mjs`, `partner.mjs`, `r2-menu-media.mjs` |
| Cloudflare history, realtime and templates | `cloudflare/worker.mjs`, `browser-rooms.mjs`, `templates.mjs` |
| Node and shared service | `server/routes/menu.mjs`, `server/routes/templates.mjs`, `server/services/templates.mjs` |
| Tests | `tests/admin-cafes.test.mjs`, `cloudflare.mjs`, `media.test.mjs`, `phase153-permissions.test.mjs`, `support/tenant-permissions.mjs` |
| Documentation | `docs/MENU_MANAGEMENT.md`, `PHASE11_PERMISSION_MATRIX.md`, `PHASE15_SECURITY_AUDIT.md`, `README.md` |

The original Phase 14 checkout, Android, frontend, Sunny Day’s GPS, deployment configuration, dependencies, schemas and bindings stay outside this change. Shared Cloudflare quota protection remains scheduled for Phase 15.4. Frontend, Android, product permission decisions, infrastructure and storage architecture remain separate approvals. Production behavior and external automatic deploy settings remain unverified.

## Phase 15.4 API validation and shared quota security

**LS-151-02 is mitigated locally and remains High.** Source-only limits allow costly requests from different sources to compete for common resources. Cold catalogue reads, distinct history cache entries, readiness probes, exact admin overview queries and application submissions now have budgets shared by all callers reaching the existing singleton AppBackend during its active lifetime. Durable Object recreation clears those counters. They do not enforce account-wide quotas or budgets across deployments. [AppBackend wiring](../cloudflare/worker.mjs) · [Admission policy](../cloudflare/quota-admission.mjs) · [Object lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)

### Scope and thresholds

| AppBackend operation | Shared fixed window | Concurrent | UTC-day soft threshold per live instance |
|---|---:|---:|---:|
| Cold public catalogue and live list combined | 32/min | 2 | 1,250,000 measured D1 rows read |
| Cold public café detail | 120/min | 8 | 250,000 rows read |
| Cold public history | 20/min | 3 | 500,000 rows read |
| Cold private history and owner report combined | 45/min | 4 | 600,000 rows read |
| Exact authenticated admin overview | 4/min | 1 | 1,000,000 rows read |
| Readiness | 60/min | 2 | No row threshold |
| Partnership submissions | 20/hour | 2 | 80 admissions |

There are seven fixed operation classes. Each read threshold counts successful D1 results with row metadata. The five thresholds total 3.6 million rows per instance per UTC day, compared with Phase 14's 4 million planning allocation. This is a soft stop checked before starting new work. Already admitted work can finish and exceed the threshold. Missing metadata and failed statements contribute no observed rows and the request/concurrency guards still apply. Session and publication checks, unmetered routes, sensor ingress and other resources are additional. Object resets and request demand make these unsuitable as provider billing totals. HTTP 429 responses include a retry time for the current window, the next UTC day, or one second for concurrency and limiter-table saturation. [Phase 14 capacity](FREE_TIER_CAPACITY.md#phase-146-fleet-capacity-and-retention)

The catalogue allowance covers two normal five-second cache refills per interval with room for invalidations. Warm and coalesced public reads bypass admission without another hop. Separate detail and history pools avoid spending the catalogue budget on those reads. The history admission allows concurrent different cafés while preserving the ten-minute cache and exact data. History keys now use only validated result-affecting parameters, so equivalent values and unused parameters share the existing entry. Admission-denied history requests cannot evict warm cache entries. The exact overview count remains uncached and exact. Four accepted scans per minute with one active scan permits normal navigation while reducing overlapping table scans. A single scan can still be expensive. Readiness remains live, with its existing schema check, so a recent success cannot conceal a new failure. The partnership limit allows more activity than one source's existing five per hour and shares the established media reservation and backpressure. Requests behind the same NAT still share existing source windows. They can use warm caching without charging the shared cold-read budgets.

| Other controls | Actual scope |
|---|---|
| Worker request quota, D1 daily quotas and DO usage | Cloudflare meters these at the account level. A rejected AppBackend request still consumes the original Worker and AppBackend calls. Browser and sensor upgrades routed outside AppBackend, and DO alarms, RPCs and SQLite work, remain outside this gate. |
| HTTP and upgrade limits | One bounded source/purpose table per Node process or Worker isolate, with at most 10,000 keys. Saturation rejects new keys without evicting active limits. Expired entries can be reclaimed at most once per second at capacity. Cloudflare uses its connecting IP header from the edge. Same-zone Worker forwarding and proxy configuration still require trusted ingress review. Node HTTP and sensor upgrades share a validated right-most proxy-side address when explicitly enabled. Untrusted or malformed forwarding falls back to the socket address. |
| Login and re-authentication | Existing source, account and concurrent login checks remain local to the process or Worker isolate. Limits retain generic HTTP errors with Retry-After. The hash RPC and protected user management rules stay as implemented in Phase 15.2. |
| Realtime and sensor ingestion | Cloudflare browser requests with incorrect Origin or no upgrade header stop before the room hop. Valid subscriptions still pass room tenant, scope, session and socket caps. Sensor device/token/assignment, connection leases, per-device rates and durable ACK/replay handling keep their existing checks. Legacy intake still counts HTTP requests, with bounded rows per request. |
| Media | Existing application-wide D1 media reservations and transform-attempt accounting survive instance restarts. R2's provider counters are account-wide. Upload concurrency is an AppBackend/isolate slot, not an account-wide slot. Dedicated media body and image limits, validation and rollback paths stay in place. |

### Input handling and safe failure

- **LS-154-01.** Equivalent history inputs no longer create independent cache entries, and invalid ranges, limits, device identifiers and recognized values are validated before the history data query. Existing 31-day ranges and pagination limits stay in place. Worker routing rejects malformed path encoding before the application DO. Ordinary Worker JSON rejects invalid UTF-8 and interrupted bodies with sanitized 400 responses, and uses existing content-type and endpoint byte limits. Oversized declared or streamed bodies return 413. Health HEAD shares the GET cache, while unsupported methods return 405. Existing nested resource checks, finite numeric validation, time parsing, upload constraints and sensor validators still apply.
- **LS-151-07 partial.** Node HTTP and sensor upgrade address selection now agree for the approved trusted proxy configuration. Legacy row-weighted admission remains a separate operating/API decision. Android v1, cadence, freshness, replay and lease behavior remain unchanged. [IP header boundaries](https://developers.cloudflare.com/fundamentals/reference/http-headers/) · [Node address selection](../server/lib/auth.mjs)
- Per-source and shared admission fail closed at a known limit. Failed operations release their concurrency slot without rolling back the request budget. Missing durable state at restart creates a fresh in-memory budget. D1 quota failures on the application and sensor paths retain existing backoff, and readiness retains its sanitized unavailable response. DO and provider failures retain generic errors and existing recovery behavior. No application admission rejection creates a new media object, updates a template, revokes a session or ACKs telemetry. Existing R2/Images failure handling preserves the active object. A measured-row stop cannot reserve capacity for unrelated endpoints or restore provider quota.

### Local before-and-after measurements

Both disposable Workerd runs used the same synthetic café, device, measurement and separately authorized metrics session. Counts subtract the metrics probe. Each HTTP request still used one Worker entry and one AppBackend call. Admission itself added **zero binding calls, zero Durable Object SQLite operations, and zero D1 writes**. All measured endpoints wrote zero D1 rows.

| Operation | Before HTTP / D1 queries / rows read | After HTTP / D1 queries / rows read |
|---|---:|---:|
| Cold public catalogue | 200 / 3 / 6 | 200 / 3 / 6 |
| Warm public catalogue | 200 / 0 / 0 | 200 / 0 / 0 |
| Cold public history | 200 / 4 / 8 | 200 / 4 / 8 |
| Equivalent history request | 200 / 4 / 8 | 200 / 1 / 1 |
| Admitted admin overview | 200 / 6 / 8 | 200 / 6 / 8 |
| Fifth sequential admin overview | 200 / 6 / 8 | 429 / 1 / 3 |

The catalogue and history selectors still use their Phase 14 paths. The small fixture illustrates new admission and caching behavior. It does not remeasure Phase 14's large-catalogue latency, actual billing, or production load. The Cloudflare regression also measured an allowed overview at 6 queries and 38 reads and its rejected counterpart at 1 query and 3 reads with different fixture data. [Phase 14 verification](D1_OPTIMIZATION_REPORT.md#phase-147-final-infrastructure-verification)

### Verification

| Local check | Result |
|---|---|
| Focused Node, sensor, R2 and Images tests | 53 passed with no skips. Includes source capacity/recovery, concurrent shared admissions from simulated callers, safe body handling, account and device behavior, upload controls and provider failures. |
| Complete Cloudflare regression | 38 passed in one run. Includes overview budget shared by separate admin sessions, warm history, authenticated and public room behavior, reconnect/replay, legacy ingestion and an injected quota failure with no ACK or receipt. |
| Complete Chromium E2E | 19 passed in one run. Includes customer, owner and administrator workflows and existing realtime behavior. |
| Disposable before/after probes and repo integrity | Both probes passed. Tested code matched the worktree. Expected file scope, documentation links, prior diff, protected paths and `git diff --check` passed. |

### Files and integrity

| Area | Files changed in Phase 15.4 |
|---|---|
| Cloudflare | `cloudflare/{core,history,partner,quota-admission,worker}.mjs` |
| Node and shared | `server/app.mjs`, `server/lib/{auth,http,sensor-gateway}.mjs`, `server/routes/auth.mjs`, `server/services/login-security.mjs`, `shared/rate-limit.mjs` |
| Tests | `tests/cloudflare.mjs`, `tests/phase154-admission.test.mjs` |
| Documentation | `docs/PHASE15_SECURITY_AUDIT.md`, `docs/README.md` |

The original checkout and Android worktree remain clean. The inherited Phase 15.3 diff is retained outside these files and the Phase 15.2 login contract remains covered. Frontend, GPS data, migrations, dependencies, bindings and deploy settings match the starting state.

### Approval and remaining production exposure

Production quotas, worker routing, log data and automatic deployment settings remain unverified. Traffic still consumes Worker requests before application admission, rooms and sensors still share account-wide backend quotas, and an authorized high-cost request can overshoot a soft threshold. Keep LS-151-02 open. A separate proposal should validate production usage and edge route exposure first, then compare an approved ingress policy and coarse durable read budgets that reuse current bindings. Evaluate checkpoint cost, object resets, endpoint fairness, and quota-pressure recovery before choosing persistence. Any dashboard/ingress config, additional bindings or storage design, provisioning, schema work, or paid option needs explicit approval. Pause before Phase 15.5.

## Phase 15.5 sensor security and telemetry integrity

### Findings and fixes

| Finding | Confirmed local behavior and impact | Phase 15.5 action |
|---|---|---|
| **LS-151-07 — Medium, partially mitigated** | HTTP and WebSocket upgrades use the same Node address selector after Phase 15.4. Legacy HTTP still charges one admission per request with up to 100 rows per batch. Effective row cost varies with batch size. | Verified trusted-proxy behavior with local fixtures. Keep the legacy request and batch policy. Approve any row-weighted policy separately, including legacy-client and retry behavior. Production proxy exposure and header replacement remain release checks. [Node proxy policy](../server/lib/auth.mjs) · [Legacy API limits](SENSOR_API.md) |
| **LS-155-01 — Medium, fixed locally** | On an authenticated Cloudflare connection, message handling could retain work ahead of the persistent minute limit while async storage was stalled. Closing a socket could leave queued work eligible to run. | Check the 16 KiB UTF-8 or binary size before queueing, cap pending work at the existing 120-message budget, and skip queued callbacks for a closed socket. Keep the existing SQLite rate window across reconnects. [Gateway queue](../cloudflare/sensors.mjs) |
| **LS-155-02 — Medium, fixed locally** | Cloudflare attachment could race credential or assignment changes after the initial auth query. An obsolete renewal could replace a successor lease, and close could write offline against a changed device scope. | Fence the online and offline writes by token hash, active assignment and source. Verify active scope before renewal and allow only the current connection to renew a live lease. Clean up a failed open or a lease renewed during disconnect using the connection ID. Node retains the credential hash and scope in socket state and rechecks them by device ID. [Cloudflare lifecycle](../cloudflare/sensors.mjs) · [Node gateway](../server/lib/sensor-gateway.mjs) · [Node device checks](../server/services/sensors.mjs) |
| **LS-155-03 — Medium, fixed locally** | A matching Cloudflare receipt could return duplicate success after the initial authorization check became stale during an asynchronous lookup. A synchronous notification failure could also interrupt ACK delivery after commit. | Recheck active device scope as part of the indexed receipt lookup. Reject mismatched payloads and leave the original measurement and receipt intact. Send the accepted ACK after the atomic D1 write batch and isolate best-effort room notification from the ACK. A disconnect after commit can recover the original timestamp with a duplicate ACK. [Receipt and commit](../cloudflare/telemetry-storage.mjs) · [Gateway delivery](../cloudflare/sensors.mjs) |

Existing bearer generation, hashing and credential compatibility were reviewed. The backend authenticates active devices against the assigned café and registered source. Rotation, revocation, disabling and reassignment invalidate stale connection scope. Telemetry keeps the Android v1 field whitelist, finite/range checks, people and noise semantics, calibrated SPL handling, and real/simulated separation. A new message may be up to seven days old or 60 seconds ahead. A matching authorized receipt can be replayed beyond the new-message age limit and returns its original acceptance timestamp. Sequence does not impose a monotonic acceptance order. Stable device and message IDs with the normalized payload hash govern replay. Authentication establishes the device identity and scope. Compromised devices can submit plausible false readings, so physical accuracy and calibration need separate checks. [Frozen protocol](SENSOR_PROTOCOL.md) · [Shared validator](../server/lib/telemetry-schema.mjs)

The pilot keeps the 15-second cadence, 30-second freshness threshold and lease sweep, existing heartbeat, and receipt preservation. No receipt cleanup is introduced. Private BrowserRoom subscriptions remain scoped by session and café, and room delivery still uses its existing authorization checks. A failed write leaves the envelope eligible for retry, and notification failure cannot undo a durable commit or create a second receipt. [BrowserRoom](../cloudflare/browser-rooms.mjs)

### Resource evidence

| Path | Before → after | Evidence |
|---|---|---|
| Typical accepted frame | 10 → 10 D1 rows written, with 7 measurement, 1 diagnostics, 2 receipt rows including indexes | Local Workerd D1 write-budget check |
| Indexed receipt miss on a new frame | 0 → 0 D1 rows read and 0 writes | Local Workerd metadata for the receipt query |
| Matching duplicate | Receipt lookup 1 → 2 D1 rows read, 0 D1 writes and 0 room RPCs. One indexed device read checks current scope. | Local Workerd metadata for the receipt query and integration replay checks |
| Accepted frame notification and rate window | 1 best-effort room RPC and 1 Gateway SQLite rate statement, both unchanged | Phase 14 baseline and Phase 15.5 code paths |
| Gateway admission and queue rejection | Normal warm lease renewal uses the existing coordinator. Queue rejection adds no D1 or SQLite work. Failed opens and disconnects racing renewal can need a connection-scoped release RPC. | Gateway code and local lease/queue checks |

[Write-budget check](../scripts/cloudflare-write-budget.mjs) · [Phase 14 baseline](D1_OPTIMIZATION_REPORT.md)

### Local verification

- Focused Node sensor and security suites passed 33 tests. They cover the shared proxy policy, device identity, source isolation, WSS, invalid frames and a reconnect with the unchanged envelope after a lost ACK.
- Cloudflare regression passed 39 checks, with the local additive migrations applied to a disposable database. The checks cover conflicting replay, restart and reconnect, wrong-café and oversized frames, disable/rotation, failed commits with retry of the same envelope, quota failure without a receipt or ACK, and browser room isolation. The first run exposed a timing assumption in the room test. It now waits for the pong while keeping snapshot assertions, and the complete rerun passed.
- Chromium E2E passed 19 checks, including authorized browser updates and simulated Android v1 telemetry. The D1 write-budget check passed.
- A disposable Workerd fixture rejected obsolete lease renewal and release without SQLite row writes. Current warm renewal used 3 SQL statements, 3 rows read and 1 row written. A separate mocked stalled handler confirmed excess pending work closed the socket with 1008, queued work for that socket did not execute, and oversized binary frames closed with 1009. These are local measurements and checks.
- The phase delta was limited to the four sensor backend modules, the existing Cloudflare test and write-budget check, and this audit and its index. Frontend, Android, the original checkout, Sunny Day’s coordinates, schemas, bindings, dependencies and deployment configuration matched their Phase 15.4 state. Earlier team changes remained intact. Git diff and local documentation links passed validation.

### Release gates and approvals

**LS-151-02 remains High and partially mitigated.** Per-device rate and queue protection does not enforce the account-wide Worker, D1 and Durable Object budgets. Carry forward Phase 15.4’s shared-quota proposal and the Phase 14 storage monitoring and replay receipt gates. Production routing, bindings, quotas, deployment settings and data remain unverified. Approve any change to proxy or edge configuration, legacy row budgets, Android, the wire contract, schemas, retention or infrastructure separately.

Before release, use an approved physical Android device over WSS with normal certificate verification. Confirm the same queued envelope survives offline operation and a lost ACK, the retry returns the original acceptance timestamp with one committed measurement, and credential disable/rotation or reassignment prevents additional old-scope submissions. Confirm recovery after an interrupted upload, inspect authorized history and diagnostics, and validate count and calibrated audio against external references. Simulator and browser tests establish backend behavior under fixtures. Hardware and authenticated production checks remain pending. [Sensor test runbook](SENSOR_TESTING.md) · [Deployment gates](D1_OPTIMIZATION_REPORT.md#proposed-production-rollout-checklist)

## Phase 15.6 R2 media security and privacy

**LS-151-08 — Medium, fixed locally.** Cloudflare public café, historical and menu image routes could finish a cache or R2 read after a café, category, product or photo lost eligibility. Private café and menu routes checked current permissions, while a replaced or detached image could still finish under the same authorized owner. Node public menu images had the same in-flight visibility gap during file reads. The final check now requires the same current media reference and publication state. Private Cloudflare file reads use one D1 query to check the active session, café ownership or existing administrator permission, and current reference together. Node checks public publication and the product’s current image after the file read. These checks withhold bytes and successful conditional responses when they observe a change. A subsequent change cannot withdraw data after response authorization. [Cloudflare delivery](../cloudflare/media.mjs) · [Café images](../cloudflare/cafe-media.mjs) · [Historical photos](../cloudflare/historical-cafe-media.mjs) · [Cloudflare menu images](../cloudflare/r2-menu-media.mjs) · [Node menu images](../server/routes/menu.mjs)

Private application photos and thumbnails keep authenticated, café-scoped URLs and bypass shared cache. Strict R2 main photos and thumbnails use the same delivery path, with café-scoped active ledger lookups. The main photo’s ledger and R2 response must agree with its expected type, checksum metadata and size for unconditional delivery. Private responses keep `private, no-cache` and `Vary: Cookie`. An authorized matching conditional request validates the current D1 reference without opening the R2 body. Public data is cached by an immutable object key after publication checks. All Cloudflare image responses retain `nosniff` and the sandbox CSP. Raw object keys are server-generated or resolved from tenant-scoped D1 references, and bucket operations validate permitted key formats. Deployed bucket privacy, external cache rules and the absence of sensitive data in external logs remain production verification requirements. [Application photos](../cloudflare/partner.mjs) · [Cache and deletion](R2_MEDIA_RUNBOOK.md#cache-and-deletion)

Upload behavior is unchanged. The 10,000,000-byte input limit, 100 MB café and 8 GB application quotas, 4,000 monthly transformation attempts, and one concurrent upload per AppBackend isolate still apply. The bounded parser rejects excessive bodies and malformed input. Raster signatures, declared MIME, dimensions and container checks restrict input to JPEG, PNG and WebP. The Images pipeline produces checked WebP primary and thumbnail images. It removes EXIF (including its GPS fields), XMP and unknown WebP chunks, while retaining the color profile when present. It does not inspect pixels or redact text visible in the image. Historical media remains byte-preserved and can contain original metadata. Production decoder behavior and actual metadata on historical objects remain unverified. [Upload admission](../cloudflare/media-upload.mjs) · [WebP processing](../cloudflare/media-optimization.mjs) · [Phase 12 upload limits and validation](R2_MEDIA_RUNBOOK.md#binding-validation-visibility-and-quota)

D1 reserves bytes transactionally before staging and checks the active version in the authorized metadata update. Transform or metadata failures preserve the previous image. Successful cleanup releases the reservation. Uncertain R2 writes and failed physical deletes leave charged journal entries for manual reconciliation. Strict R2 reads fail closed on storage errors and preserve the separation from the existing D1 bridge. A public cache hit remains eligible during an R2 outage if the final D1 check succeeds. Existing retained bridge data is unchanged. No automatic cleanup was added. For a separate approved cleanup, freeze and drain media writes, run the Super Admin dry-run through all cursors, reconcile the report against private references and backups, and obtain approval before running any deletion. Historical rewrites, infrastructure, frontend and Android remain separate approvals. [R2 object lifecycle](../cloudflare/r2-media.mjs) · [Dry-run and deletion procedure](R2_MEDIA_RUNBOOK.md#cache-and-deletion)

### Local verification

| Suite | Result |
|---|---|
| Media regression with disposable D1/R2 and a local Images double | 16 passed. Includes delayed cache and storage checks, authorization, replacement and deletion, quota and backpressure, malformed files, metadata stripping, failure recovery, migration and rollback byte parity. The offline Worker also accepted a 9,977,808-byte fixture and delivered the existing primary and thumbnail URLs. |
| Focused Node | 32 passed, including the public menu conditional request losing eligibility during a file read. |
| Cloudflare | 39 passed in one run. |
| Chromium E2E | 19 passed in one run. |

### Resource impact and changed files

- A warmed public menu image in local Workerd D1 and a controlled Cache API fixture added one D1 query, six rows read and zero writes after the cache lookup. Public file reads add one indexed final lookup on the allowed paths. The six-row figure is specific to the menu fixture. The final checks add no R2 calls, D1 writes, transformations or Durable Object calls. An authorized 304 for a strict R2 main application photo no longer fetches its body, and an unconditional HEAD uses R2 HEAD. Private stable paths combine the final session and reference checks in one query. Node public menu images add one indexed local SQLite query. The results are local. Production latency and billing remain unmeasured.
- Cloudflare delivery changed in `cloudflare/media.mjs`, `cafe-media.mjs`, `historical-cafe-media.mjs`, `r2-menu-media.mjs` and `partner.mjs`. The Node change is in `server/routes/menu.mjs`. Regression coverage changed in `tests/media.test.mjs` and `tests/menu.test.mjs`. Documentation changed in this audit, the [R2 runbook](R2_MEDIA_RUNBOOK.md) and the [index](README.md).
- Diff validation, tested-source parity and documentation links passed. The original checkout and Android checkout are clean. Phase 15.5 sensor work and earlier team contributions are intact. Frontend, Sunny Day’s GPS, schemas, bindings, dependencies and deployment configuration match the starting worktree.

**Release gates.** LS-151-02 remains High and partially mitigated. Confirm deployed R2 privacy, Images behavior, storage and quota headroom, production migration 0020 and R2-compatible rollback, automatic deployment settings, authenticated media smoke checks and physical Android ACK/replay. No production upload, cleanup or rollout was performed. [Production gates](#production-and-recovery-gates) · [Physical Android checks](#phase-155-sensor-security-and-telemetry-integrity)

## Phase 15.7 dependency and configuration security

### Dependency advisory

**LS-151-09 — Medium for LiveSpace, partially mitigated.** GHSA-37g9-w4hg-h9qr / CVE-2026-140009 is rated High and applies to ws 8.x before 8.23.0. An untrusted connected WebSocket peer can cause the vulnerable process to exhaust memory through automatic pong handling. Direct Node runtime ws was already 8.23.0. The deployed Worker uses Workerd WebSocket APIs. The affected development dependency chain was Wrangler 4.162.0 → Miniflare 5.20261113.0-beta → ws 8.21.0. [Upstream advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) · [Toolchain lockfile](../package-lock.json)

Miniflare's emulator WebSocket and DevTools servers import ws from the installed dependency tree. The scoped override makes Miniflare use the existing 8.23.0 install and removes the nested 8.21.0 entry. Wrangler and Miniflare versions are unchanged. The registry had no Wrangler 4.162.1 patch. The inspected Wrangler 4.170.0 selected a Miniflare that still declares 8.21.0. Installed distributions also contain embedded 8.21.0 code used by optional tooling, including container SSH and Wrangler tail or profiling clients. The override and npm audit cover the dependency tree. The embedded copies remain outside both. The reviewed local verification uses loopback and leaves remote tail, profiling, and container SSH outside its scope. Keep the emulator and inspector private. Review an upstream release with patched bundled copies before any broader tooling upgrade. [Manifest](../package.json) · [Wrangler releases](https://github.com/cloudflare/workers-sdk/releases)

| npm audit scope | Before | After |
|---|---:|---:|
| Runtime only | 0 | 0 |
| Full dependency tree | 3 High entries on one advisory chain | 0 reported |

### Secrets and local credential paths

- A redacted pattern scan covered 383 tracked or non-ignored worktree files and 1,026 historical blobs reachable from local refs. The matched literals were local test fixtures. The review found no confirmed production credential or tracked backup in scope. Wrangler account and binding IDs are resource identifiers. External logs, dashboards, backups, ignored files, and Git objects outside the scanned refs remain outside that evidence.
- **LS-157-01 — Low, fixed locally.** Environment files were outside the ignore rules and could be staged accidentally. The rules now cover .env and its variants and allow example files. Existing ignores for .dev.vars, local data, Wrangler state, generated assets, and .artifacts passed. Keep exports, bootstrap SQL, and failure transcripts in restricted private locations. Use private handoff for one-time sensor bearers and exclude credential-bearing files from uploaded artifacts. [Ignore policy](../.gitignore) · [Credential handling](CLOUDFLARE_DEPLOYMENT.md)
- **LS-157-02 — Low, operating risk remains.** The legacy device client requires a bearer in arguments and the simulator accepts that form. A real bearer passed in arguments can enter shell history or be visible through local process inspection. Supply the simulator's LS_SENSOR_TOKEN from a protected environment or use the physical device's private settings. A separate change can add a non-argument input to the legacy client while preserving compatibility. Phase 15.2's administrator password input remains in use. Rotation and history rewriting require separate approval. [Legacy client](../tools/device-client.mjs) · [Simulator credential input](SENSOR_TESTING.md) · [Admin password input](../server/lib/operator-password.mjs)

### Configuration and supply chain

- **Production and development.** Production enables R2 and browser realtime, leaves media maintenance off, and disables public and owner self-registration, optional public KV, and analytics intake. It defines D1, four existing Durable Object bindings including Analytics, R2, and Images. The dev file uses a separate Worker name, disables R2, and defines development-only Templates KV. Production serves built-ins without Templates KV. The dev file retains the same D1 identifier for emulation and must stay in local mode. [Production config](../wrangler.jsonc) · [Local config](../wrangler.dev.jsonc)
- **Transport and responses.** Checked-in Node defaults use loopback, disable proxy trust, and disable demo seeding in production. Node enforces Secure cookies in production and the Worker sets Secure on HTTPS. Both use HttpOnly, SameSite, and hashed session tokens. CSP, frame, sniffing, referrer, and permissions protections are present. Checked-in Worker observability is off. Verify deployed HTTPS enforcement, log capture, and trusted proxy header replacement separately. [Node configuration](../server/config.mjs) · [Cookie policy](../server/lib/auth.mjs) · [Worker headers](../cloudflare/security.mjs)
- **Build and workflow.** The only tracked workflow is manually triggered with read-only contents access. It installs from the lockfile and runs tests and a Wrangler dry-run. It has no pull request trigger or production deployment step. GitHub Actions use version tags and the Node version floats within 22.x. Pinning actions by reviewed commit SHA and disabling checkout credential persistence are options for a separately approved workflow change. The lockfile records install hooks for esbuild, workerd, and optional fsevents. Clean installs and the local build passed. The static build allowlist excludes backend source, databases, and secret files. [Verification workflow](../.github/workflows/backend-verification.yml) · [Static build](../scripts/cloudflare-assets.mjs)
- **Recovery.** Both historical configs rejected ordinary Wrangler dry-runs through their explicit build hooks. The current R2-enabled dry-run passed. Preserve the R2-aware rollback path and verify deployed bindings and external automatic deployment settings before release. [Historical recovery guard](CLOUDFLARE_DEPLOYMENT.md#historical-recovery-configurations) · [R2-aware rollback](R2_MEDIA_RUNBOOK.md#rollback)

### Verification and change inventory

- Clean lockfile installs and dependency resolution passed on Node 26/npm 12 and Node 22/npm 10. The Node 22 install left the lockfile byte-for-byte intact. The npm 12 install reported two blocked tooling postinstall hooks and the build and emulator tests passed with its installed platform packages. Runtime and full registry audits passed after the override.
- All five Wrangler configs parsed. The first disposable assertion omitted the existing Analytics Durable Object binding. The corrected check passed with all four expected bindings and confirmed the asset allowlist, headers and flags. The current Cloudflare build dry-run succeeded. Both historical dry-runs failed through their intentional recovery guards.
- 27 Node sensor tests, 16 media tests and 39 full local Cloudflare checks with Chromium coverage passed. Resource and credential checks used a disposable workspace and a clean environment.
- The phase changed the root npm manifest, lockfile, ignore rules, this audit, the [deployment guide](CLOUDFLARE_DEPLOYMENT.md), and the [documentation index](README.md). Git diff, exact dependency delta, worktree and branch checks, and changed documentation links passed. The original checkout and Android checkout are clean. Frontend, Sunny Day’s coordinates, schemas, binding definitions, workflows, existing media, and the earlier team changes match the starting worktree.

**Release gates.** LS-151-02 remains High and partially mitigated. LS-151-07 still requires separate approval for a legacy row-weighted budget and production proxy verification. Retain production quota and storage checks, private R2 verification, automatic deployment verification, the pending migration 0020 ledger check, authenticated smoke tests, and physical Android WSS, durable ACK, and replay validation. Production credentials and resources were outside this audit. [Production and recovery gates](#production-and-recovery-gates)

## Phase 15.8 backup and disaster recovery

### Local restore evidence

The [focused rehearsal](../tests/cloudflare-recovery.mjs) used the current locked toolchain and disposable synthetic fixtures. Wrangler exported the migrated local D1 to SQL and imported it into fresh local D1. Native SQLite reported integrity ok and zero foreign-key violations in both copies. The compared tables matched across the export, including the migration ledger, sessions and roles, device hashes and revocation, measurements and receipts, media pointers and both quota ledgers. There were zero legacy payload rows in photo_bytes and zero non-null legacy menu or historical payloads in the restored fixture. The rehearsal also applied 0020 to a fresh migration sequence and twice over a separate fixture built with historical 0015/0016. The latter kept its gallery row, indexes and triggers intact. [Migration 0020](../cloudflare/migrations/0020_historical_gallery_schema.sql)

The D1-only restore had no copied Durable Object storage or R2 objects. Authorized private and public uncached media reads failed safely while the bucket was empty, and anonymous private access was denied. A separate copy restored five objects with checksums, content type and checksum metadata. The restored cover, thumbnail, historical photo, menu image and private application photo matched the fixture bytes on their existing URLs. Conditional delivery, owner/admin access, cross-owner denial, expired sessions and revoked sensor credentials passed. Café and global media quota totals matched the ledger. [R2 recovery](R2_MEDIA_RUNBOOK.md#rollback)

A simulated client sent a frame and ignored its first ACK. The restored Worker returned duplicate with the receipt's original timestamp and left one measurement and one receipt. Another Worker restart in R2-enabled media maintenance kept the photo readable, denied the media write and returned the same duplicate ACK. This verifies local Workerd behavior against a recovered D1 checkpoint and separate R2 copy. It does not establish production TLS, the behavior of a physical Android outbox, or recovery after losing a receipt committed beyond the checkpoint. [Android v1 protocol](SENSOR_PROTOCOL.md)

### Compatibility and remaining risks

- Current R2-enabled source passed the local Worker dry-run and the restored-data rehearsal with both signup flags off. Both legacy Wrangler recovery builds stopped at their intentional build guards. R2-off or pre-cleanup bridge versions are unsafe for storage that contains R2-only media. Historical R2-version IDs and earlier source revisions need independent compatibility review before selection. A production rollback candidate must serve current URLs, permissions and sessions, GPS, Android v1 replay and the applied additive schema with matching current bindings and flags.
- A Worker rollback selects code and version configuration while retaining current storage. A D1 restore is a separate incident action. It can lose acknowledged frames and receipts and rewind revocation, ownership, credential rotation and application claims. No current procedure can recreate post-checkpoint telemetry that a client already removed after an ACK without an independent recoverable copy. Reconcile post-checkpoint writes and authorization state before reopening traffic. R2 copies, DO SQLite, KV, and runtime version/secret inventory require their own verification. Local restart and recreation results do not establish provider point-in-time recovery or the existence of a coordinated production backup. [Recovery inventory and decisions](CLOUDFLARE_DEPLOYMENT.md#disaster-recovery-and-release-checklist) · [Worker rollback rules](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
- Carry forward LS-151-02 **High and partially mitigated**, LS-151-07's legacy batch policy and proxy verification, LS-151-09's bundled tooling exposure, and LS-157-02's command-line bearer exposure. Production backup access, migration, credential changes, data restore, R2 repair and rollout each need explicit authorization. Outstanding gates include production quota and R2 privacy, current version and bindings, the actual 0020 ledger status, automatic deployment settings, authenticated smoke checks and physical Android WSS, ACK and replay. The proposed recovery times and checkpoint age are planning targets. [Production release gates](#production-and-recovery-gates)

### Files and verification scope

Changes were limited to the focused rehearsal and the [deployment guide](CLOUDFLARE_DEPLOYMENT.md#disaster-recovery-and-release-checklist), [R2 runbook](R2_MEDIA_RUNBOOK.md#rollback), this audit, and the [documentation index](README.md). No runtime or configuration changes were needed. Verification used the focused rehearsal and three dry-runs; full application suites remain for the final release review. Repository diff validation checked the original checkout, Android, frontend, Sunny Day's coordinates, schemas, bindings, media data and earlier team contributions against their starting state.

## Phase 15.9 final security and reliability verification

**CONDITIONAL PASS.** The core release suites, D1 budgets, and recovery rehearsal passed. The inherited harness failure was resolved locally in [Phase 15.9.1](#phase-1591-final-verification-harness-repair). Production release gates remain open. Baseline is main at 3e6a9d7. Phase 15.1–15.8 are complete locally. Phase 15.9 consolidates the work and assesses release readiness. The local evidence covers request and authentication hardening, tenant and media authorization, sensor integrity, bounded admission, dependency mitigation and disaster recovery. Production approval remains gated on the outstanding findings and the live checks below.

### Final findings register

Severity is retained for the identified impact. Fixed Locally describes the bounded issue under test, with applicable deployment gates still pending. Original entries without a recorded severity are marked Unrated. Blocking decisions apply to production release, and any risk acceptance requires explicit sign-off. No open item has approved deferral in this assessment.

| Finding | Original → current severity | Status | Mitigation and evidence | Residual exposure and decision | Release blocking |
|---|---|---|---|---|---|
| LS-151-01 malformed Node request handling | High → High | Fixed Locally | Guarded URL and request parsing, sanitized 400/413, stream interruption coverage in Phase 15.2 Node tests. | Verify deployed proxy and Node service behavior if used. | No local blocker |
| LS-151-02 shared quota exhaustion | High → High | Partially Mitigated | Bounded process/source limits and live AppBackend budgets. Workerd verified shared local admission, warm paths, and quota error without telemetry ACK or receipt. | Worker entry, DO routes and other services share provider quotas. Instance budgets reset and can overshoot. Verify active usage and agree a response with named owners. Shared durable or edge controls need approval. | Yes, headroom and an approved mitigation or explicit risk decision |
| LS-151-03 untrusted toast markup | Medium → Medium | Open | Existing publication review and CSP remain. Source finding persists and E2E exercises ordinary flows. | Attacker-controlled markup can reach toast rendering. The deployed script-execution impact is unverified. Frontend team owns a text-node fix and DOM regression. Frontend remains locked in this scope. | Release decision required with frontend owner |
| LS-151-04 login admission and timing | Medium → Medium | Fixed Locally | Source plus normalized account and concurrent limits, dummy verification and generic responses. Node and Cloudflare cover parity and account/session behavior. | Isolate-local counters can reset. Verify production CPU, lockouts, and timing or rejection patterns. Shared durable login policy is separate. | No local blocker |
| LS-151-05 Node SSE backpressure | Medium → Medium | Open | Connection caps and polling fallback remain. Source review still finds unbounded per-stream buffering. Existing tests cover ordinary realtime. | If Node SSE serves live traffic, a slow subscriber can increase memory during sustained broadcasts. Approve backend cap and cleanup, with a controlled slow-writer test. | Conditional on production Node SSE exposure |
| LS-151-06 claim expiry and reissue | Medium → Medium | Open | Hashed claims are consumed atomically, and concurrent claim tests still allow one winner. Trial registration remains off by default. | Unused valid claims have no expiry. Decide expiry, old pending claims and operator reissue before changing either runtime. | Release decision required with product owner |
| LS-151-07 legacy ingest policy and proxy | Medium → Medium | Partially Mitigated | Shared validated Node address selector. Focused tests cover proxy configuration, device assignment, source and replay. | Legacy request-based budget can admit up to 100 readings/request. Approve row-weighting, legitimate batch/retry semantics and verify deployed proxy trust. | Conditional on production proxy and legacy intake exposure |
| LS-151-08 media revocation and versions | Medium → Medium | Fixed Locally | Final session, scope and reference checks precede body or 304. Storage/cache interleaving tests, R2 and Node checks passed in Phase 15.6. | Sent bytes cannot be withdrawn. Verify deployed private bucket and external cache rules. | Production privacy gate |
| LS-151-09 development WebSocket dependency | Medium → Medium, vendor High | Partially Mitigated | Scoped Miniflare override resolves installed ws 8.23.0. Audits, clean installs and local emulator tests passed. | Bundled 8.21.0 code remains in optional tooling. Keep local tooling private and review a patched upstream release. | Conditional on optional tooling exposure |
| LS-151-10 administrator password in arguments | Medium → Medium | Fixed Locally | Hidden prompt and explicit stdin replace positional password input. Synthetic PTY, rejection and CLI tests cover redaction. | Existing historical shell/log exposure is unverified. Credential rotation requires separate approval. | No local blocker |
| LS-153-01 private browser room bootstrap | Unrated → Medium | Fixed Locally | Final session and café check before private delivery. Workerd covers invalid Origin/scope, cross-café access and active session revocation. | Verify authenticated production subscriptions and reconnect. | Production smoke gate |
| LS-153-02 private history cache fill | Unrated → Medium | Fixed Locally | Authorize before cache hits and recheck pending private results. Workerd covers owner history, tenant isolation and cache behavior. | Verify owner/admin scopes on production fixtures. | Production smoke gate |
| LS-153-03 template write revocation window | Unrated → Medium | Fixed Locally | Recheck before mutation. Stepped local storage and tenant tests exercise revocation and intended access. | Storage and session DB remain separate. Actual TEMPLATES namespace, if present, requires separate verification. | Conditional on binding and use |
| LS-154-01 input and equivalent-key admission | Unrated → Medium | Fixed Locally | Early validation and canonical history inputs. Node and Workerd cover malformed/oversized requests and bounded admissions. | Provider metering and account-wide exposure remain under LS-151-02. | No separate blocker |
| LS-155-01 gateway queued work | Medium → Medium | Fixed Locally | Early 16 KiB check and pending-work cap. Local stalled-task fixture and oversized-frame integration cover the guard. | Per-object control. Shared pressure remains under LS-151-02. | No separate blocker |
| LS-155-02 lease and connection scope | Medium → Medium | Fixed Locally | Active scope and connection-ID fencing. Lease fixture and integration exercised obsolete renewal/release, revocation and reconnect. | Hardware WSS lifecycle and credential changes need an approved check. | Physical Android gate |
| LS-155-03 receipt authorization and ACK isolation | Medium → Medium | Fixed Locally | Indexed receipt authorization and commit-before-ACK. Workerd and recovery exercise conflict, failed writes, reconnect and original timestamp after replay. | A D1 rewind can lose post-checkpoint receipts and committed frames. Verify backups and physical replay. | Recovery and physical Android gates |
| LS-157-01 local environment files | Low → Low | Fixed Locally | Ignore rules cover environment files and allow examples. Redacted file/history checks and static allowlist reviewed. | Ignored local files and remote secrets/logs remain outside scan. | No local blocker |
| LS-157-02 sensor bearer in CLI arguments | Low → Low | Open | Simulator supports protected environment input. Source review confirmed legacy argv contract remains. | Real bearer arguments may persist in history or process listings. Approve protected stdin or environment input and operator guidance before use with production credentials. | Conditional on production credential handling |
| LS-159-01 inherited verification failure | Unrated → Low | Fixed Locally | The repaired harness exercises strict R2 staging, reconciliation, authorization and retry. The original failure was reproduced on clean 3e6a9d7. | The workflow invokes the same script and the Node 22 local command passed. Hosted workflow execution remains pending. | Local harness blocker cleared |

### Minimal options for unresolved items

| Priority and owner | Option | Cost and approval |
|---|---|---|
| P0 · LS-151-02 · Operations/backend | Verify account headroom and set alert ownership. If exposure warrants it, review narrow ingress controls or coarse durable budgets for cold, expensive routes with measured fairness. | Dashboard and traffic review first. Any edge rule, binding or durable state needs separate approval, ongoing quota/storage overhead measurement and load/legitimate-retry regression. The exact admin count remains a scan. |
| P1 · LS-151-03 · Frontend team | Render untrusted toast text with text nodes and append trusted icons separately. | Small frontend change and DOM/flow tests. Separate frontend approval and ownership. |
| P1 · LS-151-05 · Backend | Disconnect a persistently backpressured SSE stream at a bounded buffer threshold. | Small backend change and stream cleanup/fallback tests. May increase reconnect or polling work for slow clients. Verify Node exposure first. |
| P1 · LS-151-06 · Product/backend | Choose a claim age based on existing timestamps if valid and a secure operator reissue procedure for already pending claims. | Product approval plus explicit treatment of old claims and boundary/concurrency tests in both runtimes. Separate approval for UI, schema or migration changes. |
| P1 · LS-151-07 · Operations/backend | Review trusted proxy and price legacy admissions by actual accepted batch size. | API/operating approval and legacy backlog compatibility tests. Storage/coordination overhead depends on design. Keep Android v1 and current limits until approved. |
| P2 · LS-151-09 · Tooling | Keep emulator and optional remote tooling scoped to trusted peers. Evaluate an upstream release with patched embedded copies. | Static artifact inspection plus emulator, browser/media and sensor compatibility runs. Any major upgrade needs approval. |
| P2 · LS-157-02 · Operator tooling | Prefer approved protected credential input today and add stdin or equivalent to the legacy client in a separate change. | Small CLI/docs and fake-token redaction tests. Credential rotation or Git history rewrite require separate authorization. |


### Consolidated verification and resource evidence

| Local check | Result |
|---|---|
| Complete Node suite | 266 passed, zero failures or skips. Includes the 16 media checks, with Workerd R2 and Images coverage, and the Node sensor, auth, claims, and tenant tests. |
| Complete Cloudflare regression | 39 checks passed, including Chromium-backed realtime integration, denied admission, durable ACK, and replay. |
| Complete Chromium E2E | 19 passed, zero failures. |
| D1 read budget | Passed. Indexed latest lookup one row, live summary four rows, empty legacy lookup zero rows, and the exact admin count still scans. |
| D1 write budget | Passed. Typical telemetry 10 rows written per accepted frame, with 7 measurement, 1 device, and 2 receipt rows including indexes. |
| Business D1 regression | Failed on the candidate and again in a clean 3e6a9d7 baseline snapshot at the same staged-object-key assertion. The current strict R2 integration passed. See LS-159-01. |
| Disposable recovery | Passed. D1 integrity and foreign keys, 0020 compatibility, separate R2 restoration and restored ACK/replay passed. |
| Runtime and full npm audit | Both reported zero. Optional bundled tooling exposure remains documented under LS-151-09. |
| Wrangler build and recovery guards | Current dry-run passed. Both historical configurations failed at their intentional build hooks. |
| Git and documentation | Scope and changed content, protected files, links, redacted secret scan and diff whitespace checked. |

The inherited Phase 11 script passes a legacy R2 fixture to createMenuStorage. Since Phase 12, that adapter saves legacy D1 bytes and returns no R2 staging key. Strict R2 writes use the newer menu media path. The assertion fails at the same line using the original checkout's dependency tree and a clean baseline source snapshot. This is an inherited harness failure that would stop the manual verification workflow. The script, workflow, and assertions were preserved. [Failing check](../scripts/phase11-d1-check.mjs#L50) · [Legacy adapter](../cloudflare/menu-media-storage.mjs#L4) · [Manual workflow](../.github/workflows/backend-verification.yml#L21)

The combined suites covered valid login and session lifecycle, trial flags off, one-time claims, Owner/Admin/Super Admin workflows, cross-café isolation, private realtime and media authorization, R2 replacement and upload budget behavior, malformed requests, Android v1 simulator compatibility and durable replay. The reviewed Phase 15 changes keep the established upload ceilings, 15-second Cloudflare pilot reporting cadence and 30-second freshness threshold, and leave receipt retention unchanged. Hardware and production controls still require separate verification.

| Path | Local measurement or established benchmark |
|---|---|
| Admission | No new binding hop, Durable Object SQLite statement or D1 write for budget accounting. Cold catalogue fixture stayed at 3 queries and 6 D1 rows read, and a warm public catalogue stayed at zero D1 reads. The current suite measured 6 queries / 38 reads admitted overview and 1 query / 3 reads rejected overview. |
| History and catalogue | Equivalent history inputs use one key. The Phase 15.4 replay was 4 queries / 8 rows before versus 1 / 1 after. Phase 14 evidence remains the 50-café public catalogue at 141 → 29 SQL statements, owner catalogue 442 → 20, and cold history 46 → 5. The final run reused that large-workload evidence and verified the selectors and cache behavior with the current small fixtures. |
| Sensor accepted and replay | The indexed receipt miss stayed at zero rows read. The matching receipt query increased from 1 to 2 reads to check current scope, with zero D1 writes and no room RPC on duplicate. Typical accepted frames stayed at 10 D1 writes. Calibrated SPL remains the Phase 14 baseline of 11 writes per accepted frame. Phase 14 gateway and fan-out results remain one SQLite rate statement per accepted frame, 50 → 4 snapshot encodes in the 50-subscriber fixture and zero empty-room telemetry SQL reads. |
| Media | The warm public menu-image fixture added 1 D1 query and 6 rows read for final publication verification, with zero writes, extra R2 calls or transformations. Authorized strict R2 application photo 304 uses the current D1 reference without a body fetch. |
| Login | Eligible unknown or disabled accounts can now incur one dummy scrypt check, with bounded concurrent hashing and admission. Production CPU, latency and quota costs are unmeasured. |

All figures describe local fixtures or prior local benchmarks. The AppBackend budgets reset on object recreation and share only calls reaching the live instance. Provider-wide request budgets, billing and production exposure remain unverified. [Phase 14 baseline](D1_OPTIMIZATION_REPORT.md#phase-147-final-infrastructure-verification) · [Phase 15 admission evidence](#phase-154-api-validation-and-shared-quota-security)

### Phase 15.9 prioritized production release gates

Every live item below has status **Production Verification Required**. This assessment made no production access or changes.

| Priority | Read-only evidence to obtain after access approval | Separate approval for state-changing work or release |
|---|---|---|
| P0 · Local verification gate | LS-159-01 passed locally with the workflow’s Node version and unchanged command. | Hosted workflow and Git actions remain subject to approval. |
| P0 · Release control and identity | Verify automatic builds/deploys are disabled at source integration and Cloudflare. Record the live Worker, active version, route and compatibility settings, binding IDs for D1, DO classes, R2, Images and assets, optional KV, and secret names/owners. Confirm intended registration, R2, TLS and cache policy. | Any Git action, external configuration change, or manual deployment. |
| P0 · Availability and unresolved risk | Verify actual D1 storage/read/write, Worker and DO request/storage, R2 usage/operations and Images headroom. Record risk owner and stop criteria for LS-151-02. Verify R2 bucket privacy and external routes/cache rules. | Approve risk disposition, usage monitoring/alerts and any edge or shared quota solution separately. Decide the open Medium findings with the relevant owners and document any explicit risk acceptance. |
| P0 · Schema, backups and rollback | Read the actual 0020 ledger and schema, reconcile former 0015/0017 and historical 0016 names, inventory a restricted checkpoint and separate R2 copy/manifest, and select a retained compatible rollback version. Check DO and runtime configuration and secret recovery independently. | Explicitly approve sensitive export/copy, additive migration, restore or rollback one at a time. Test a coordinated checkpoint in isolation. Preserve post-checkpoint receipt, telemetry and revocation state. |
| P1 · Monitoring and recovery readiness | Inventory current storage growth, alert ownership and headroom. Reserve at least 20% of applicable daily quotas for normal operations and unexpected traffic. Phase 14 models 4.93 MB/day for one continuously reporting pilot sensor and roughly 81 days to the 400 MB planning threshold from an empty footprint. Use actual storage to set the checkpoint. | Establish alerts and reach a retention decision before the threshold. Scaling, raw-data retention, receipt design or changes to cadence require separate approval. |
| P1 · Final smoke and hardware | Plan authenticated owner/admin, cross-café, private realtime, R2 body/304 and public signup-denial checks. Confirm the physical Android WSS session, accepted/duplicate timestamps, lost ACK, offline replay and credential-change behavior. Agree read-only observations first. | Explicitly approve any smoke writes, test credential changes, and controlled rollout. Halt on a permissions/privacy regression, wrong binding, migration mismatch, lost acknowledgments or sustained readiness failure. |

[Recovery checklist](CLOUDFLARE_DEPLOYMENT.md#disaster-recovery-and-release-checklist) · [Pilot conditions](FREE_TIER_CAPACITY.md#phase-147-pilot-release-conditions)

### Diff and contribution integrity

Against main 3e6a9d7 the complete Phase 15 worktree has **55 files, +2,344 / −291 lines**. This includes Phase 15.9.1. Phase 15.9 itself changed only this audit and the documentation index. No files are staged.

| File | Change | Added | Removed |
|---|---|---:|---:|
| .gitignore | Modified | 4 | 0 |
| README.md | Modified | 3 | 1 |
| cloudflare/browser-rooms.mjs | Modified | 5 | 5 |
| cloudflare/cafe-media.mjs | Modified | 25 | 9 |
| cloudflare/core.mjs | Modified | 31 | 3 |
| cloudflare/historical-cafe-media.mjs | Modified | 21 | 6 |
| cloudflare/history.mjs | Modified | 3 | 3 |
| cloudflare/media.mjs | Modified | 33 | 9 |
| cloudflare/menu.mjs | Modified | 2 | 2 |
| cloudflare/partner.mjs | Modified | 32 | 21 |
| cloudflare/quota-admission.mjs | Added | 63 | 0 |
| cloudflare/r2-menu-media.mjs | Modified | 25 | 8 |
| cloudflare/sensors.mjs | Modified | 79 | 26 |
| cloudflare/telemetry-storage.mjs | Modified | 14 | 3 |
| cloudflare/templates.mjs | Modified | 5 | 4 |
| cloudflare/worker.mjs | Modified | 87 | 35 |
| docs/CLOUDFLARE_DEPLOYMENT.md | Modified | 38 | 4 |
| docs/MENU_MANAGEMENT.md | Modified | 1 | 1 |
| docs/PHASE11_PERMISSION_MATRIX.md | Modified | 17 | 4 |
| docs/PHASE15_SECURITY_AUDIT.md | Added | 549 | 0 |
| docs/R2_MEDIA_RUNBOOK.md | Modified | 5 | 3 |
| docs/README.md | Modified | 9 | 1 |
| docs/SENSOR_BACKEND.md | Modified | 1 | 1 |
| docs/SENSOR_DEMO.md | Modified | 1 | 1 |
| docs/SENSOR_PROTOCOL.md | Modified | 1 | 1 |
| package-lock.json | Modified | 0 | 22 |
| package.json | Modified | 5 | 0 |
| scripts/bootstrap-super-admin.mjs | Modified | 2 | 7 |
| scripts/cloudflare-write-budget.mjs | Modified | 20 | 3 |
| scripts/phase11-d1-check.mjs | Modified | 128 | 17 |
| server/app.mjs | Modified | 13 | 13 |
| server/create-admin.mjs | Modified | 36 | 8 |
| server/index.mjs | Modified | 1 | 1 |
| server/lib/auth.mjs | Modified | 17 | 8 |
| server/lib/http.mjs | Modified | 27 | 17 |
| server/lib/operator-password.mjs | Added | 34 | 0 |
| server/lib/sensor-gateway.mjs | Modified | 7 | 12 |
| server/routes/admin.mjs | Modified | 1 | 1 |
| server/routes/auth.mjs | Modified | 10 | 5 |
| server/routes/menu.mjs | Modified | 10 | 2 |
| server/routes/owner.mjs | Modified | 1 | 1 |
| server/routes/templates.mjs | Modified | 7 | 6 |
| server/services/login-security.mjs | Added | 43 | 0 |
| server/services/sensors.mjs | Modified | 10 | 1 |
| server/services/templates.mjs | Modified | 12 | 7 |
| shared/rate-limit.mjs | Added | 25 | 0 |
| tests/admin-cafes.test.mjs | Modified | 16 | 0 |
| tests/cloudflare-recovery.mjs | Added | 310 | 0 |
| tests/cloudflare.mjs | Modified | 111 | 5 |
| tests/media.test.mjs | Modified | 85 | 3 |
| tests/menu.test.mjs | Modified | 8 | 1 |
| tests/phase152-auth.test.mjs | Added | 166 | 0 |
| tests/phase153-permissions.test.mjs | Added | 33 | 0 |
| tests/phase154-admission.test.mjs | Added | 81 | 0 |
| tests/support/tenant-permissions.mjs | Added | 71 | 0 |

Relative to the baseline, frontend, Android, Sunny Day’s checked-in location data and GPS guard, existing media and fixture assets, schemas, environment or deployment configuration, bindings and workflows are preserved. The original web checkout and Android sibling checkout remain clean at their starting revisions. The Phase 15.1–15.8 working changes outside the two final documents match the tested snapshot. The bounded scan found no confirmed credential, backup or generated artifact in the reviewed Git changes. Production coordinates and deployed configuration were not queried.

**Proposed commit message** `fix(security): harden LiveSpace backend and verify recovery`

### Roadmap after approval

- **Phase 16 — Documentation and Developer Handover.** Documentation only. Preserve historical reports, attribution and team contributions.
- **Phase 17 — Final Testing and Controlled Production Release.** Use the outstanding release gates and separate approval for each external action.
- Frontend and Android remain locked. Frontend performance optimization belongs to the frontend team.

Phase 15.9 stops for explicit approval.

## Phase 15.9.1 final verification harness repair

**PASS for local Phase 15 verification.** LS-159-01 is Fixed Locally. The historical assertion checked that a write that reached R2 before reporting failure left a durable staging key, could be safely reconciled, and could be retried without storing image payloads in D1. The Phase 11 harness used the obsolete adapter contract. The legacy adapter now stores D1 bytes, while strict R2 records staged versions in the media object ledger.

The harness now uses the strict menu upload/read routes and production reconciliation logic with local Workerd D1/R2 and a sharp-backed Images fixture. After writing both variants, the injected failure returns 503. The old product reference, version and primary bytes stay intact, both staged variants remain verifiable and charged, and Super Admin reconciliation under maintenance clears them. Dry-run preserves both objects. A successful retry activates the primary and thumbnail, verifies their bytes, checksums, MIME and quota totals, retires the superseded objects, and leaves all D1 menu payloads null. Cross-owner reads and writes and a mismatched café path are denied. The preexisting menu, inventory, review, promotion and readiness assertions remain. The measured strict replacement used 25 local D1 statements, 62 rows read and 40 rows written, including index and trigger work. [Harness](../scripts/phase11-d1-check.mjs)

The unchanged workflow command passed on Node 22 using the locked dependency tree. The focused media tests and current Wrangler dry-run also passed. Phase 15.9's full-suite results were reused. The hosted workflow was outside this local verification. The delta for this step is the harness, this audit and the documentation index. No runtime, workflow or configuration files changed. [Manual verification workflow](../.github/workflows/backend-verification.yml)

**Merge readiness.** Ready for Git review and a separately approved merge, subject to the repository's required hosted checks. Production readiness remains conditional. LS-151-02 stays High and partially mitigated. The open findings and P0/P1 production gates retain their approval requirements. Phase 16 is documentation and developer handover only. Phase 17 is final testing and controlled production release. [Release gates](#phase-159-prioritized-production-release-gates)
