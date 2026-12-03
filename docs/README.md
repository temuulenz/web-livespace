# LiveSpace documentation

| Topic | Documents |
|---|---|
| v1.0 requests and Phase 13.5 status | [Backend requirements](BACKEND_REQUESTS.md), [Final review and release gates](BACKEND_REQUESTS.md#final-review-and-release-gates), [Floor sensor proposal](BACKEND_REQUESTS.md#requirement-8-proposal), [Backend API contract](PHASE11_API_CONTRACT.md#phase-135-backend-contract), [OpenAPI](openapi.yaml) |
| Infrastructure audit | [Phase 14.1 D1 and runtime baseline](D1_OPTIMIZATION_REPORT.md#phase-141-audit-and-baseline), [Phase 14.1 capacity model](FREE_TIER_CAPACITY.md#phase-141-capacity-model) |
| Retention and scaling | [Phase 14.6 audit and proposals](D1_OPTIMIZATION_REPORT.md#phase-146-retention-and-capacity), [Phase 14.6 fleet model](FREE_TIER_CAPACITY.md#phase-146-fleet-capacity-and-retention) |
| Phase 14 final review | [Verification and measured results](D1_OPTIMIZATION_REPORT.md#phase-147-final-infrastructure-verification), [Rollout checklist](D1_OPTIMIZATION_REPORT.md#proposed-production-rollout-checklist), [Pilot release conditions](FREE_TIER_CAPACITY.md#phase-147-pilot-release-conditions) |
| Security and reliability | [Phase 15.1 audit and threat model](PHASE15_SECURITY_AUDIT.md), [Phase 15.2 authentication and sessions](PHASE15_SECURITY_AUDIT.md#phase-152-authentication-and-session-security), [Phase 15.3 authorization](PHASE15_SECURITY_AUDIT.md#phase-153-role-and-permission-security), [Phase 15.4 abuse protection](PHASE15_SECURITY_AUDIT.md#phase-154-api-validation-and-shared-quota-security), [Phase 15.5 sensor integrity](PHASE15_SECURITY_AUDIT.md#phase-155-sensor-security-and-telemetry-integrity), [Phase 15.6 media security](PHASE15_SECURITY_AUDIT.md#phase-156-r2-media-security-and-privacy), [Phase 15.7 dependencies and configuration](PHASE15_SECURITY_AUDIT.md#phase-157-dependency-and-configuration-security), [Phase 15.8 recovery rehearsal](PHASE15_SECURITY_AUDIT.md#phase-158-backup-and-disaster-recovery), [Phase 15.9 final assessment](PHASE15_SECURITY_AUDIT.md#phase-159-final-security-and-reliability-verification), [Phase 15.9.1 harness repair](PHASE15_SECURITY_AUDIT.md#phase-1591-final-verification-harness-repair), [Permission matrix](PHASE11_PERMISSION_MATRIX.md), [Phase 15 implementation proposal](PHASE15_SECURITY_AUDIT.md#phase-15-implementation-proposal) |
| Runtime architecture | [Node and static demo](ARCHITECTURE.md), [Cloudflare](CLOUDFLARE_ARCHITECTURE.md), [Realtime](REALTIME_ARCHITECTURE.md), [Caching](CACHE_STRATEGY.md) |
| Deployment and recovery | [Manual rollout and templates](CLOUDFLARE_DEPLOYMENT.md#phase-135-trial-configuration-and-templates), [Disaster recovery checklist](CLOUDFLARE_DEPLOYMENT.md#disaster-recovery-and-release-checklist), [R2 media and recovery](R2_MEDIA_RUNBOOK.md), [Cloudflare testing](CLOUDFLARE_TESTING.md) |
| Sensors and floor plans | [Android v1 protocol](SENSOR_PROTOCOL.md), [Remote sensor control](SENSOR_PROTOCOL.md#optional-device-management-v1-cloudflare), [Sensor testing](SENSOR_TESTING.md), [Floor-plan editor](FLOOR_PLAN_EDITOR.md) |
| Historical records | [Initial deployment](PHASE_E_PROGRESS.md), [Phase 7.2](PHASE7_2_REPORT.md), [Phase 11](PHASE11_PROGRESS.md) |

## Current project plan

- **Phase 16 — Documentation and Developer Handover.** Documentation only, preserving historical reports and team contributions.
- **Phase 17 — Final Testing and Controlled Production Release.** Begin only after explicit approval and use the [Phase 15 release gates](PHASE15_SECURITY_AUDIT.md#phase-159-prioritized-production-release-gates).

Frontend and Android remain locked. Frontend performance optimization belongs to the frontend team.
