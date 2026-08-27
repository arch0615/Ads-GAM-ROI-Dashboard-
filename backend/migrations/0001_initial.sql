-- 0001_initial.sql
-- Baseline schema for the ROI dashboard.
--
-- Design notes:
--
-- * Multi-tenant: every business row is scoped by tenant_id, and every
--   API query filters on it in a WHERE clause. Tenants map to the
--   client's business (one tenant = one owner + their team).
--
-- * Users have a role per tenant via tenant_members. Roles are:
--     owner    — full access; can invite/remove other users
--     admin    — full access minus destructive tenant-level actions
--     employee — read + write on data, but no user management
--
-- * Google Ads and GAM accounts hang off tenants. An MCC (manager
--   account) shows up in google_accounts with is_mcc = true and the
--   child accounts have parent_customer_id referencing its customer_id.
--
-- * daily_metrics is the fact table for Ads spend, keyed by
--   (tenant, google_account, campaign, date). Populated by the Ads
--   sync worker.
--
-- * gam_campaign_revenue is the fact table for GAM revenue attributed
--   to a Google Ads campaign via utm_campaign={campaignid}. Populated
--   by the GAM sync worker.
--
-- * The Ads × GAM join is by (tenant_id, campaign_id, date) — cheap
--   because both sides have a composite index on that tuple.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE tenants (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name          TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email           TEXT NOT NULL UNIQUE,
    password_hash   TEXT NOT NULL,
    display_name    TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at   TIMESTAMPTZ
);

CREATE TABLE tenant_members (
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'employee')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id)
);

CREATE INDEX idx_tenant_members_user ON tenant_members(user_id);

-- Google Ads accounts. `is_mcc` distinguishes manager (MCC) accounts
-- from serving accounts; `parent_customer_id` links a child serving
-- account to the MCC that manages it. `refresh_token` is issued once
-- during OAuth and lives here (encrypted at rest via pgcrypto helpers
-- added in a later migration once the key management story is fixed).
CREATE TABLE google_accounts (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    customer_id           TEXT NOT NULL,
    parent_customer_id    TEXT,
    account_name          TEXT,
    currency              TEXT,
    is_mcc                BOOLEAN NOT NULL DEFAULT false,
    refresh_token         TEXT,
    status                TEXT NOT NULL DEFAULT 'connected',
    last_synced_at        TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, customer_id)
);
CREATE INDEX idx_google_accounts_tenant ON google_accounts(tenant_id);

-- Google Ad Manager networks. Auth is by service-account JSON,
-- uploaded per network. We store the JSON on disk (path in
-- service_account_path) rather than in the DB.
CREATE TABLE gam_accounts (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                 UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    network_code              TEXT NOT NULL,
    display_name              TEXT,
    currency                  TEXT,
    service_account_email     TEXT,
    service_account_path      TEXT,
    status                    TEXT NOT NULL DEFAULT 'connected',
    last_synced_at            TIMESTAMPTZ,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, network_code)
);
CREATE INDEX idx_gam_accounts_tenant ON gam_accounts(tenant_id);

-- Campaign catalog. We keep the readable name + status here so the
-- fact table stays lean. `campaign_id` is the Ads-side numeric id
-- (kept as TEXT because Ads returns it as string in some APIs).
CREATE TABLE campaigns (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            UUID NOT NULL REFERENCES tenants(id)          ON DELETE CASCADE,
    google_account_id    UUID NOT NULL REFERENCES google_accounts(id)  ON DELETE CASCADE,
    campaign_id          TEXT NOT NULL,
    name                 TEXT,
    status               TEXT,
    channel_type         TEXT,
    daily_budget_micros  BIGINT,
    target_cpa_micros    BIGINT,
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, campaign_id)
);
CREATE INDEX idx_campaigns_account ON campaigns(google_account_id);

-- Ads spend fact table. One row per (campaign, date). Costs in the
-- account's native currency (currency column on google_accounts).
-- Revenue and profit columns are populated during the roll-up query,
-- not here — this table is spend-side only.
CREATE TABLE daily_metrics (
    tenant_id           UUID NOT NULL REFERENCES tenants(id)          ON DELETE CASCADE,
    google_account_id   UUID NOT NULL REFERENCES google_accounts(id)  ON DELETE CASCADE,
    campaign_id         TEXT NOT NULL,
    date                DATE NOT NULL,
    impressions         BIGINT NOT NULL DEFAULT 0,
    clicks              BIGINT NOT NULL DEFAULT 0,
    conversions         NUMERIC(12, 2) NOT NULL DEFAULT 0,
    cost_micros         BIGINT NOT NULL DEFAULT 0,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, google_account_id, campaign_id, date)
);
CREATE INDEX idx_daily_metrics_lookup ON daily_metrics(tenant_id, campaign_id, date);

-- GAM revenue attributed to an Ads campaign via utm_campaign. Match
-- key with daily_metrics is (tenant_id, campaign_id, date). We store
-- revenue in USD (converted at ingest) plus the native amount for
-- audit / display, and impressions for eCPM math.
CREATE TABLE gam_campaign_revenue (
    tenant_id           UUID NOT NULL REFERENCES tenants(id)       ON DELETE CASCADE,
    gam_account_id      UUID NOT NULL REFERENCES gam_accounts(id)  ON DELETE CASCADE,
    campaign_id         TEXT NOT NULL,
    date                DATE NOT NULL,
    impressions         BIGINT NOT NULL DEFAULT 0,
    revenue_usd         NUMERIC(14, 4) NOT NULL DEFAULT 0,
    revenue_native      NUMERIC(14, 4) NOT NULL DEFAULT 0,
    currency_native     TEXT,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, gam_account_id, campaign_id, date)
);
CREATE INDEX idx_gam_rev_lookup ON gam_campaign_revenue(tenant_id, campaign_id, date);

-- GAM revenue per (url, utm_source) for the placement-level view.
-- Populated from GAM's URL + custom-dimension report. Used by the
-- Placement Cleanup workflow to identify losers by URL.
CREATE TABLE gam_url_revenue (
    tenant_id       UUID NOT NULL REFERENCES tenants(id)       ON DELETE CASCADE,
    gam_account_id  UUID NOT NULL REFERENCES gam_accounts(id)  ON DELETE CASCADE,
    date            DATE NOT NULL,
    url             TEXT NOT NULL,
    utm_source      TEXT,
    utm_campaign    TEXT,
    utm_placement   TEXT,
    impressions     BIGINT NOT NULL DEFAULT 0,
    revenue_usd     NUMERIC(14, 4) NOT NULL DEFAULT 0,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, gam_account_id, date, url, utm_source)
);
CREATE INDEX idx_gam_url_rev_date ON gam_url_revenue(tenant_id, date);
CREATE INDEX idx_gam_url_rev_campaign ON gam_url_revenue(tenant_id, utm_campaign);

-- Sync status per (tenant, source, subject). Lets the UI badge freshness
-- and the worker skip work when a recent sync already succeeded.
CREATE TABLE sync_state (
    tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    source              TEXT NOT NULL,     -- 'google_ads', 'gam_campaign', 'gam_url'
    subject             TEXT NOT NULL,     -- customer_id, network_code, etc.
    last_started_at     TIMESTAMPTZ,
    last_finished_at    TIMESTAMPTZ,
    last_status         TEXT,              -- 'ok', 'error'
    last_error          TEXT,
    PRIMARY KEY (tenant_id, source, subject)
);

-- Migration ledger — the runner in scripts/migrate.js appends here
-- after each successful file.
CREATE TABLE schema_migrations (
    filename    TEXT PRIMARY KEY,
    applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
