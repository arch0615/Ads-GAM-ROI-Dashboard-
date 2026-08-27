-- 0002_campaign_history_placements.sql
--
-- * campaign_history — audit trail for every action taken on a
--   campaign from inside our dashboard (CPA change, budget change,
--   restart, pause, negation-of-placement). Feeds the History tab.
--
-- * placement_actions — ledger of placement negations. One row per
--   URL negated per campaign, whether the actor was a human or a
--   Traffic Manager rule.
--
-- * placement_cleanup_settings — per-tenant knobs for the Placement
--   Cleanup workflow (min spend, ROI cutoff, auto-mode toggle).

BEGIN;

CREATE TABLE campaign_history (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    campaign_id   TEXT NOT NULL,
    action        TEXT NOT NULL,   -- 'target_cpa_updated', 'restarted', 'paused', 'negated_placement', ...
    payload       JSONB,           -- shape depends on action
    actor         TEXT,            -- 'user:<uuid>' or 'rule:<uuid>'
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_campaign_history_lookup ON campaign_history(tenant_id, campaign_id, created_at DESC);

CREATE TABLE placement_actions (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    campaign_id    TEXT NOT NULL,
    url            TEXT NOT NULL,
    action         TEXT NOT NULL,   -- 'negate' | 'undo'
    actor          TEXT NOT NULL,   -- 'user:<uuid>' | 'rule:<uuid>'
    ads_response   JSONB,           -- raw response snippet for audit
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_placement_actions_recent ON placement_actions(tenant_id, created_at DESC);

CREATE TABLE placement_cleanup_settings (
    tenant_id           UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    min_spend_usd       NUMERIC(10, 2) NOT NULL DEFAULT 20,
    roi_cutoff_pct      NUMERIC(6, 2)  NOT NULL DEFAULT -10,
    lookback_days       INTEGER        NOT NULL DEFAULT 7,
    auto_mode           BOOLEAN        NOT NULL DEFAULT false,
    updated_at          TIMESTAMPTZ    NOT NULL DEFAULT now()
);

COMMIT;
