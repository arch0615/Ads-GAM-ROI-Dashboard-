-- 0003_rules.sql — Traffic Manager rules + audit trail.
--
-- A rule = a boolean expression over per-campaign metrics + a list
-- of actions to run when the expression is true. Body stored as
-- JSONB so we don't have to migrate the schema every time we add a
-- new metric field or action verb.
--
-- Rule modes:
--   off       ignored by the scheduler
--   dry_run   evaluated; matching campaigns produce rule_runs rows
--             with status='proposed'. An admin has to click Apply
--             for the action to actually run against Ads.
--   live      matching campaigns cause the actions to execute
--             immediately with rule_runs status='applied'.

BEGIN;

CREATE TABLE rules (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    mode          TEXT NOT NULL DEFAULT 'off'
                       CHECK (mode IN ('off', 'dry_run', 'live')),
    -- body shape:
    --   {
    --     trigger: {
    --       window_days: 7,
    --       min_spend_usd: 50,
    --       filter: { roi_lt: -20 }  // or roi_gt, spend_gt, ...
    --     },
    --     actions: [
    --       { type: 'pause_campaign' },
    --       { type: 'adjust_budget', percent: -50 },
    --       { type: 'notify', channel: 'email', message: '...' }
    --     ]
    --   }
    body          JSONB NOT NULL,
    created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_rules_tenant ON rules(tenant_id);

CREATE TABLE rule_runs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    rule_id         UUID NOT NULL REFERENCES rules(id)    ON DELETE CASCADE,
    campaign_id     TEXT NOT NULL,
    trigger_snapshot JSONB NOT NULL,  -- what metrics fired the rule
    proposed_actions JSONB NOT NULL,  -- the actions body, per this run
    status           TEXT NOT NULL CHECK (status IN ('proposed', 'applied', 'dismissed', 'error')),
    applied_by       UUID REFERENCES users(id) ON DELETE SET NULL,
    result           JSONB,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_rule_runs_review ON rule_runs(tenant_id, status, created_at DESC);

COMMIT;
