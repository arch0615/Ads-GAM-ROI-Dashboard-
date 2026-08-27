# API Reference

All endpoints are same-origin (`/api/*`). Session is an httpOnly
cookie set by `POST /api/auth/login` and cleared by
`POST /api/auth/logout`. Every mutation is JSON-body.

Every tenant-scoped path carries `:tenantId` and requires the caller
to be a member. Role is enforced by `requireRole(minRole)`.

## Auth

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| POST | `/api/auth/login` | — | — | Sets session cookie |
| POST | `/api/auth/logout` | — | — | Clears cookie |
| GET | `/api/auth/me` | session | — | Current user + tenants + roles |

## Users (per tenant)

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/api/tenants/:tenantId/users` | admin+ | List tenant users |
| POST | `/api/tenants/:tenantId/users` | admin+ | Create or attach existing user |
| PATCH | `/api/tenants/:tenantId/users/:userId` | admin+ | Change role or reset password |
| DELETE | `/api/tenants/:tenantId/users/:userId` | admin+ | Remove from tenant |

## Google Ads accounts

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/api/tenants/:tenantId/google-accounts` | employee+ | List connected Ads accounts |
| GET | `/api/tenants/:tenantId/google-accounts/oauth-url` | admin+ | Returns URL to Google consent screen |
| GET | `/api/oauth/google-ads/callback` | — | OAuth callback (redirect target) |
| POST | `/api/tenants/:tenantId/google-accounts/:id/sync` | employee+ | Trigger a sync for a single account |
| DELETE | `/api/tenants/:tenantId/google-accounts/:id` | admin+ | Disconnect account |

## GAM networks

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/api/tenants/:tenantId/gam-accounts` | employee+ | List connected GAM networks |
| POST | `/api/tenants/:tenantId/gam-accounts` | admin+ | multipart upload of service-account JSON + network code |
| POST | `/api/tenants/:tenantId/gam-accounts/:id/sync` | employee+ | Trigger sync |
| DELETE | `/api/tenants/:tenantId/gam-accounts/:id` | admin+ | Disconnect |

## Campaigns

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/api/tenants/:tenantId/campaigns` | employee+ | List campaigns with rollup metrics for the window (`?from&to`) |
| GET | `/api/tenants/:tenantId/campaigns/:campaignId` | employee+ | Campaign detail: daily series, ad groups, creatives, placements |
| GET | `/api/tenants/:tenantId/campaigns/:campaignId/history` | employee+ | Action history for the campaign |
| PATCH | `/api/tenants/:tenantId/campaigns/:campaignId` | admin+ | Change target CPA or status (writes to Ads via API) |
| POST | `/api/tenants/:tenantId/campaigns/:campaignId/restart` | admin+ | Re-enable a paused campaign |

## Calendar

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/api/tenants/:tenantId/calendar` | employee+ | Daily spend / revenue / profit / ROI, filtered by `?from&to&google_account_id&campaign_id` |

## Placement Cleanup

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/api/tenants/:tenantId/placements/candidates` | employee+ | URLs below ROI threshold |
| POST | `/api/tenants/:tenantId/placements/negate` | admin+ | Negate one or many placements at Ads |
| GET | `/api/tenants/:tenantId/placements/actions` | employee+ | History of negation actions |
| GET | `/api/tenants/:tenantId/placements/settings` | admin+ | Threshold + auto-mode toggle |
| PUT | `/api/tenants/:tenantId/placements/settings` | admin+ | Update threshold or auto-mode |

## Traffic Manager

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/api/tenants/:tenantId/rules` | employee+ | List rules |
| POST | `/api/tenants/:tenantId/rules` | admin+ | Create a rule |
| PATCH | `/api/tenants/:tenantId/rules/:id` | admin+ | Update rule body / mode |
| DELETE | `/api/tenants/:tenantId/rules/:id` | admin+ | Delete rule |
| GET | `/api/tenants/:tenantId/rules/runs` | employee+ | Recent rule runs (`?status=proposed` for the review queue) |
| POST | `/api/tenants/:tenantId/rules/runs/:id/apply` | admin+ | Apply a proposed run (dry-run → live) |
| POST | `/api/tenants/:tenantId/rules/runs/:id/dismiss` | admin+ | Dismiss a proposed run without applying |

## Sync state

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/api/tenants/:tenantId/sync-state` | employee+ | Freshness by source + subject for the badges |

## Health

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Bare 200 for nginx health probes |
| GET | `/health/db` | 200 iff a `SELECT 1` succeeds |

## Error format

All error responses:
```json
{ "error": "human-readable message" }
```
`4xx` for client errors, `5xx` for server errors. The message is
safe to display; the message never leaks stack traces.
