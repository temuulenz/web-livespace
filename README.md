<div align="center">
  <a href="https://livecafe.space/"><img src="logo.webp" width="88" alt="LiveSpace logo"></a>
  <h1>LiveSpace</h1>
  <p>Find a café in Ulaanbaatar by location, atmosphere, and available live measurements.</p>
  <p>
    <a href="https://github.com/temuulenz/web-livespace/actions/workflows/backend-verification.yml"><img src="https://github.com/temuulenz/web-livespace/actions/workflows/backend-verification.yml/badge.svg?branch=main" alt="Manual backend verification"></a>
    <a href="https://github.com/temuulenz/web-livespace/commits/main/"><img src="https://img.shields.io/github/last-commit/temuulenz/web-livespace/main?label=last%20commit" alt="Last commit on main"></a>
  </p>
  <p><strong><a href="https://livecafe.space/">Open the live demo</a></strong></p>
  <p>
    <a href="#overview">Overview</a> · <a href="#architecture">Architecture</a> ·
    <a href="#development">Development</a> · <a href="#deployment">Deployment</a> ·
    <a href="#progress-and-roadmap">Roadmap</a> · <a href="#security-and-privacy">Security</a>
  </p>
</div>

## Overview

LiveSpace combines a café directory with sensor-backed views and tools for café operators. It runs as a static demo, a local Node.js application, or a Cloudflare Worker.

| Who | What they can do |
| --- | --- |
| Visitors | Browse the map and café pages, filter by purpose and available conditions, explore floor plans, and view published menus and promotions. Signed-in users can save favourites. |
| Café owners | Manage café details, menus, and inventory, respond to reviews, and view authorized sensor diagnostics and history for their cafés. |
| Administrators | Register cafés, manage onboarding and owner assignments, edit floor plans, provision sensor devices, and moderate reviews. |

The map uses MapLibre and OpenFreeMap tiles with OpenStreetMap attribution. It falls back to an illustrated SVG map when the interactive map is unavailable. Demo and simulated observations are labelled. Live views show freshness and leave unmeasured values unknown. [Live visualization](docs/LIVE_VISUALIZATION.md)

## Architecture

The browser uses native JavaScript modules, HTML, CSS, Canvas, and the repository's small framework. It runs without a frontend build step. The local server uses Node's built-in HTTP and SQLite with `ws` for sensor WebSockets. [Application architecture](docs/ARCHITECTURE.md) · [Frontend framework](docs/FRAMEWORK.md)

```mermaid
flowchart LR
    B["Browser"] --> S["Static demo"]
    B -->|Local API and SSE| N["Node.js server"]
    N --> L[("SQLite and local media")]
    B -->|Hosted API and WebSockets| W["Cloudflare Worker"]
    W --> A["AppBackend Durable Object"]
    W --> R["Café BrowserRoom Durable Objects"]
    A --> D[("D1")]
    R --> D
    A -->|Authorized media| O[("Private R2")]
    A -->|Image transforms| I["Cloudflare Images"]
```

<details>
<summary><strong>Cloudflare bindings and rollout status</strong></summary>

| Service | Implementation and deployment status |
| --- | --- |
| Workers and Static Assets | The `livespace` Worker routes API requests and WebSocket upgrades. Static Assets serve the public frontend. |
| D1 | Stores accounts, sessions, cafés, devices, measurements, replay receipts, and media references. Schema changes use ordered SQL migrations. |
| Durable Objects | `AppBackend` handles application requests. `SensorGateway` handles device sessions and ingestion. `BrowserRoom` provides café-scoped snapshots and updates with polling fallback. |
| R2 and Images | Phase 12 uses private `MEDIA_BUCKET` storage and the `IMAGES` binding. New uploads produce WebP images and thumbnails. D1 tracks references and quotas. Existing media URLs were preserved through cutover and legacy binary cleanup. |
| KV floor-plan templates | Implemented with `TEMPLATES` in local Worker development. The Node server uses a local JSON file. Production has no `TEMPLATES` binding. With the template routes deployed and no binding, the Worker lists built-ins and returns 503 for template writes. |
| KV public profile cache | The optional `PUBLIC_CACHE` path is implemented. The production configuration leaves `LS_KV_PUBLIC_ENABLED=0`. |
| Analytics Durable Object | `AnalyticsAggregator` implements deduplication and summary aggregation. Collection remains disabled by the production configuration with `LS_ANALYTICS_ENABLED=0`. |

[R2 media runbook](docs/R2_MEDIA_RUNBOOK.md) · [Browser realtime](docs/REALTIME_ARCHITECTURE.md) · [Analytics design](docs/ANALYTICS_ARCHITECTURE.md) · [Floor-plan templates](docs/LIVE_VISUALIZATION.md#floor-plan-templates)

</details>

<details>
<summary><strong>Android sensors and real-time telemetry</strong></summary>

The Android-compatible v1 contract uses `/ws/sensors`, registered device bearer tokens, and café assignments. Production uses WSS with normal certificate verification. The client should keep a durable outbox and retry the same message ID and envelope after reconnecting.

```mermaid
sequenceDiagram
    participant A as Android client or simulator
    participant G as Sensor gateway
    participant D as SQLite or D1
    participant V as Browser update channel
    A->>G: Connect with registered device bearer token
    G->>D: Validate device and café assignment
    A->>G: Send v1 telemetry with stable message ID
    G->>D: Validate and commit reading and replay receipt
    D-->>G: Commit succeeds
    G-->>A: Accepted ACK
    G-->>V: Publish sanitized update after commit
    Note over A,G: Replay of a committed message returns a duplicate ACK
    Note over V: Node uses SSE. Cloudflare uses café rooms and polling.
```

Heartbeats confirm transport liveness. Observation timestamps determine freshness. Readings feed café views, authorized diagnostics, and 5-, 15-, and 60-minute history. A people count does not infer free seats or seat positions. Uncalibrated dBFS stays separate from SPL.

The backend contract and simulator are verified. Physical Android capture, calibration, coverage, and endurance still require validation.

[Wire protocol](docs/SENSOR_PROTOCOL.md) · [Sensor backend](docs/SENSOR_BACKEND.md) · [Demo setup](docs/SENSOR_DEMO.md) · [Test evidence](docs/SENSOR_TESTING.md)

</details>

## Development

**Full local application** · Node.js 22.13 or newer

```bash
npm ci
npm run create-admin -- dev@example.invalid
npm start
```

The admin setup prompts for a hidden password. Automation can supply one password line on standard input with `--password-stdin`.

Open [localhost:8080](http://127.0.0.1:8080/) and use `#admin` for the dashboard. The server seeds demo cafés on first run. Use disposable local data for tests. [Local architecture and configuration](docs/ARCHITECTURE.md)

<details>
<summary><strong>Static demo, local Worker, and verification commands</strong></summary>

Serve the static demo over HTTP so native module imports work. It uses bundled café data.

```bash
python -m http.server 8000 --bind 127.0.0.1
```

The standard local Worker command keeps R2 delivery disabled. Use `wrangler.dev.jsonc` with Wrangler's local mode for the development `TEMPLATES` binding.

```bash
npm run cf:migrate
npm run cf:dev
```

| Check | Command |
| --- | --- |
| Node and shared code | `npm test` |
| Sensor protocol and history | `npm run test:sensors` |
| Cloudflare integration with disposable local storage | `npm run test:cloudflare` |
| Static frontend in Chromium | `npm run test:browser` |
| Full local application in Chromium | `npm run test:e2e` |

Set `BROWSER_PATH` to an installed Chromium executable if required. Browser checks use disposable profiles. [Cloudflare testing guide](docs/CLOUDFLARE_TESTING.md)

To generate simulated readings, register a simulator in `#admin`, supply its token through `LS_SENSOR_TOKEN`, and substitute its assigned device and café IDs.

```bash
npm run sensor:simulate -- --device LS-SIM-001 --location ACTUAL-CAFE-ID --people 8 --noise=-37.1
```

</details>

<details>
<summary><strong>Repository guide</strong></summary>

| Area | Entry points |
| --- | --- |
| Browser application | [app.js](app.js), [framework/](framework/), [features](js/features/), [styles](styles/) |
| Floor plans and sensor projections | [Simulation](js/simulation/), [live views](js/live/) |
| Local API and database | [Server assembly](server/app.mjs), [SQLite migrations](server/lib/db.mjs) |
| Hosted API and database | [Worker](cloudflare/worker.mjs), [D1 migrations](cloudflare/migrations/), [Wrangler config](wrangler.jsonc) |
| API contracts | [OpenAPI](docs/openapi.yaml), [sensor API](docs/SENSOR_API.md), [business API](docs/PHASE11_API_CONTRACT.md) |

</details>

## Deployment

Start with a dry-run against the repository defaults.

```bash
npm run cf:check
```

For an approved rollout, run `npx wrangler deploy` from the repository root. The default [Wrangler config](wrangler.jsonc) sets `LS_R2_MEDIA_ENABLED=1` and `LS_MEDIA_MAINTENANCE=0` and binds private R2, Images, D1, and the Durable Object classes.

> **Production safety**
>
> Record the active version and an approved R2-aware rollback version. Verify the D1 backup and review pending migrations before applying changes. Keep R2 reads available during recovery because the legacy D1 image payloads were removed. Keep development bindings out of production. Review the effective build settings before enabling automatic deployments. Remote migrations and namespace creation require separate approval.

After rollout, verify readiness, public and authorized private image delivery, upload and cleanup with disposable media, and browser and sensor WebSockets. [Deployment and recovery](docs/CLOUDFLARE_DEPLOYMENT.md) · [Phase 12 operations](docs/R2_MEDIA_RUNBOOK.md)

## Progress and roadmap

| Delivered milestone | Scope |
| --- | --- |
| Sensor phases A–D | Authenticated ingestion, simulator, live browser projections, authorized diagnostics, and historical aggregation. |
| Phase E | Cloudflare backend and verified hosted sensor transport. |
| Phase 7.2 infrastructure | Café-scoped browser rooms and optional profile caching and analytics paths. The latter two remain disabled in production. |
| Phase 11A–D | Menus, inventory, ratings and reviews, and promotions. |
| Phase 12 | Private R2 delivery, Images optimization, verified legacy copy, controlled upload reopening, and legacy D1 binary cleanup. |

**Remaining work**

- Validate physical Android capture, calibration, reconnect and outbox behavior, and device endurance.
- Provision a production `TEMPLATES` namespace after approval if custom template management is needed there.
- Measure sustained combined sensor, business, and media workloads before claiming production capacity.
- Advanced forecasting remains unimplemented. Any future model needs eligible real observations and quality validation.

[Sensor deployment checkpoint](docs/PHASE_E_PROGRESS.md) · [Business feature progress](docs/PHASE11_PROGRESS.md) · [Media operations](docs/R2_MEDIA_RUNBOOK.md)

## Security and privacy

- Passwords use scrypt. Browser authentication uses HttpOnly sessions. Sensitive writes recheck role, session, and applicable café ownership.
- Device tokens are stored as hashes and rechecked on established sensor connections. Keep bearer tokens and backup exports out of Git.
- Private photos are served through authorized application routes. R2 is private, and the application validates uploads and strips EXIF and XMP from new WebP outputs.
- The sensor protocol excludes raw recordings, facial recognition, and identity tracking. Public views omit private diagnostics and credentials.
- Browser location is requested when visitors select the map location control and stays in the browser.

[Access control](docs/SUPER_ADMIN.md) · [Sensor protocol](docs/SENSOR_PROTOCOL.md) · [Media validation and permissions](docs/R2_MEDIA_RUNBOOK.md)
