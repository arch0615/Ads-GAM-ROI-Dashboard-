# Database Schema

PostgreSQL 16. Every business table is scoped by `tenant_id`. Every
API query filters on it in a WHERE clause. Migration files live in
`backend/migrations/` and run in lexical order via
`npm run migrate`.

## Design principles

1. **Multi-tenant strict**. One row leak across tenants is a bug.
   The API layer always filters by the caller's tenant.
2. **IDs, not names**. The Ads × GAM join uses Google's numeric
   campaign_id (as TEXT because the Ads API returns it as string),
   never campaign name. Julio can rename freely and attribution
   never breaks.
3. **Native + USD stored side by side** for revenue. USD for
   dashboard rollups, native for audit against the GAM console.
4. **Fact tables are lean**. Names, budgets, and metadata live in
   `campaigns`; `daily_metrics` is spend + counts only.
5. **Idempotent syncs**. Every fact table has a PRIMARY KEY on the
   natural business key (tenant + account + campaign + date). Syncs
   use ON CONFLICT DO UPDATE so re-running a window is safe.

## Tables (migration 0001)

### `tenants`
| column | type | notes |
|---|---|---|
| id | UUID PK | `gen_random_uuid()` |
| name | TEXT | display name |
| created_at | TIMESTAMPTZ | |

### `users`
| column | type | notes |
|---|---|---|
| id | UUID PK | |
| email | TEXT UNIQUE | lowercased at write |
| password_hash | TEXT | bcrypt |
| display_name | TEXT | optional |
| last_login_at | TIMESTAMPTZ | updated at each successful login |

### `tenant_members`
`(tenant_id, user_id)` PK. `role` is one of `owner`, `admin`, `employee`.
Enforced at the API layer via `requireRole(minRole)` which checks
rank in `ROLE_RANK`. Guardrails prevent removing the last owner.

### `google_accounts`
Google Ads customers. One row per serving account and per MCC.
`is_mcc = true` marks a manager. Child accounts link to their MCC
via `parent_customer_id`. Unique on `(tenant_id, customer_id)`.

`refresh_token` is stored plain-text in this initial migration and
will be moved behind pgcrypto in a follow-up migration once the key
management story is nailed down (env-managed KEK, not a hard-coded
literal).

### `gam_accounts`
GAM networks. Auth is by service-account JSON, uploaded per network
via the UI. The JSON is written to `service_account_path` on disk,
outside the DB. Unique on `(tenant_id, network_code)`.

### `campaigns`
Ads campaign catalog: name, status, channel_type, budget, target CPA.
Unique on `(tenant_id, campaign_id)`. Populated by the Ads sync
worker. Held here (not in `daily_metrics`) so the fact table stays
narrow.

### `daily_metrics`
Ads spend fact table. PK is `(tenant_id, google_account_id, campaign_id, date)`.
Cost is stored in **micros** (Google's canonical unit — 1 USD =
1_000_000 micros) which avoids float rounding. USD conversion for
display happens at query time.

Columns: `impressions BIGINT, clicks BIGINT, conversions NUMERIC(12,2),
cost_micros BIGINT`.

Indexed on `(tenant_id, campaign_id, date)` for the calendar / Ads×GAM
join.

### `gam_campaign_revenue`
GAM revenue attributed to an Ads campaign via `utm_campaign={campaignid}`.
PK is `(tenant_id, gam_account_id, campaign_id, date)`. Revenue in
both USD (for the roll-up) and native (for audit). Impressions
included for eCPM.

### `gam_url_revenue`
GAM revenue per (URL, `utm_source`). PK is
`(tenant_id, gam_account_id, date, url, utm_source)`. Used by the
Placement Cleanup workflow to find bad landing pages. Indexed on
`utm_campaign` for the drill-down.

### `sync_state`
Freshness ledger. PK is `(tenant_id, source, subject)` where source is
one of `google_ads`, `gam_campaign`, `gam_url` and subject is the
account customer_id or network_code. Used by the UI to show "synced
X min ago" badges and by the scheduler to skip work when a recent
sync succeeded.

### `schema_migrations`
Ledger of applied migration filenames. Populated by
`backend/scripts/migrate.js` after each successful file.

## Tables (added in later migrations)

### `campaign_history` (migration 0002)
Per-day snapshot of campaign state (status, budget, target CPA) plus
the user action that changed it. Used by the "history" column in the
campaigns list.

### `placement_actions` (migration 0002)
Ledger of placement negation actions. Each row is one placement
negated at Google Ads (or slated to be by the automation), with a
column for the actor (user or 'rule:<id>'), the campaign id, and the
placement URL/domain.

### `rules` (migration 0003)
Traffic Manager rules. JSONB body carries the trigger + actions. See
`docs/USE_CASES.md#traffic-manager`.

### `rule_runs` (migration 0003)
Every evaluation of a rule, including proposed actions in dry-run
mode. Enables the "review before apply" flow.

## Migration convention

New migrations are added with the next zero-padded number (`0002_`,
`0003_`, ...). Every migration is transactional; a failed file rolls
back and the runner stops.
