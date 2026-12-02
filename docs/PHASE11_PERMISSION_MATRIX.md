# Current Phase 11 permission matrix

| Operation | Guest | Registered customer | Owner | Admin / Super Admin |
|---|---|---|---|---|
| Published menu/images, public inventory, public reviews/ratings | Active cafes only | Same | Same | Same |
| Menu CRUD, bulk/import, private product image access | No | No | Actual owned café only | Any café through the established menu routes |
| Inventory owner reads/mutations/private movements | No | No | Actual owned cafe only | Actual owned cafe only |
| Create review/report visible review | No | Registered session | Same | Same |
| Read own review/edit/delete | No | Own review only | Own review only | Own review only |
| Read owner reviews, reply/edit/delete reply, report hidden review | No | No | Actual owned cafe only | Actual owned cafe only |
| Review moderation queue/reports/audit/hide/restore | No | No | No | Admin role required |
| Rating reconciliation maintenance utility | No | No | No | Admin/operator only |
| Physical menu orphan reconciliation | No HTTP route | No HTTP route | No HTTP route | Trusted local operator utility only |
| Private promotions and preview | No | No | Actual owned café only | Actual owned café only |

Inventory, review replies and private promotions require current café ownership. Menu maintenance also permits administrators to act on any café. Category, product, variant and image lookups still require the resource to belong to the café in the route. A cafe mismatch returns 404; missing/revoked session 401; wrong role/author/origin 403. Owners cannot delete/hide another customer's negative review. Admin moderation does not alter author identity or immutable Super Admin account restrictions. Exact quantities are public only when enabled. Reports, movement history, receipts, private media storage locations and audit actors never enter public projections. Public reviews identify a display name without account IDs/emails and are explicitly unverified. Sensitive mutations derive actors from current sessions and persist audits atomically.

Full transport, request, response, pagination, cache and realtime contracts: MENU_MANAGEMENT.md, INVENTORY_MANAGEMENT.md, RATINGS_AND_REVIEWS.md. Existing Android sensor credentials/protocol and physical hardware verification status are unchanged.

11D promotion management requires current café ownership, including at commit. Public list contains active published rules only, with currently visible associated menu IDs. Preview/configuration/draft details are owner-only. Administrative role alone cannot edit another owner's promotions. Readiness endpoint is public, generic and does not expose credentials/binding names. Sensitive existing Node/CF legacy owner/admin writes and A–D business mutations now revalidate database identity/session in their atomic write boundary.

Rollback recovery integration on main: newer PUT /api/v1/admin/cafes/{id}/owner is preserved. Its shared ownership policy now also checks current session/credential version at commit; the existing 409 owner_changed contract is retained. Admin/cafe-target checks and audit remain unchanged.

## Phase 15.3 authorization review

| Identity | Verified scope in Node and Cloudflare |
|---|---|
| Anonymous visitor | Public active-café projections, published items/media and public templates. May submit a partnership application. Private reports, media and administration require a user session. |
| Customer | Own account, favorites and reviews within existing restrictions. May redeem a valid one-time claim for an unowned café. Cannot grant roles or use owner/admin operations merely by supplying an ID. |
| Café owner | Current assigned cafés for dashboard, report, settings, application-photo append, menu, inventory, promotions and owner review work. Private sensor history and direct application-photo reads stay tenant-scoped. |
| Administrator | Existing cross-café operational control, menu maintenance, device assignments, visualization, moderation, private sensor history and application-photo reads. Owner settings/reports, inventory, promotions and owner review operations still require ownership. Admin controls template writes and normal account management. |
| Super Admin | All regular admin permissions, protected administrator account operations, privileged audit access and the additional Cloudflare media administration scope. The immutable identity remains protected from API changes. |
| Sensor identity | Only its authorized device, café and source on sensor ingress. No browser/private WebSocket, operator or account permissions. |

Cloudflare private browser rooms require the appropriate session and scope. Public room frames and Node public SSE carry public projections only. Inventory notifications use those existing paths. No separate user-notification permission surface was found in this checkpoint. Node retains its filesystem-backed media and SSE routes, and Cloudflare retains R2/KV capability gates and BrowserRoom WebSockets. [Phase 15.3 security record](PHASE15_SECURITY_AUDIT.md#phase-153-role-and-permission-security) · [Super Admin matrix](SUPER_ADMIN.md)
