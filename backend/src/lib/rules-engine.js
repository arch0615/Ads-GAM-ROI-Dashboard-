// Rules engine. Evaluates every rule against every campaign inside
// its window, records a rule_run per (rule, matching campaign), and
// — for LIVE rules — executes the actions immediately.
//
// The action executor is deliberately generic: an action is a
// `{ type, ...params }` object; each type has a handler that takes
// (tenantId, campaign, params, ctx) and returns the result payload
// for rule_runs.result.

const { pool } = require('../db/pool');
const ads = require('./google-ads');

function daysAgoIso(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

// Fetch per-campaign metrics for the rule window. Returns a map
// { campaign_id -> { spend, revenue, profit, roi, impressions, clicks } }.
async function loadCampaignMetrics(tenantId, windowDays) {
  const from = daysAgoIso(windowDays - 1);
  const to = daysAgoIso(0);
  const { rows } = await pool.query(
    `WITH spend AS (
       SELECT campaign_id,
              SUM(cost_micros)::bigint AS cost_micros,
              SUM(impressions)::bigint AS impressions,
              SUM(clicks)::bigint      AS clicks
         FROM daily_metrics
        WHERE tenant_id = $1 AND date BETWEEN $2::date AND $3::date
        GROUP BY campaign_id
     ),
     revenue AS (
       SELECT campaign_id, SUM(revenue_usd)::numeric AS revenue_usd
         FROM gam_campaign_revenue
        WHERE tenant_id = $1 AND date BETWEEN $2::date AND $3::date
        GROUP BY campaign_id
     )
     SELECT c.campaign_id, c.name, c.status,
            COALESCE(s.cost_micros, 0)              AS cost_micros,
            COALESCE(s.impressions, 0)              AS impressions,
            COALESCE(s.clicks, 0)                   AS clicks,
            COALESCE(r.revenue_usd, 0)::numeric     AS revenue_usd
       FROM campaigns c
       LEFT JOIN spend   s ON s.campaign_id = c.campaign_id
       LEFT JOIN revenue r ON r.campaign_id = c.campaign_id
      WHERE c.tenant_id = $1`,
    [tenantId, from, to],
  );
  const out = new Map();
  for (const r of rows) {
    const spend = Number(r.cost_micros) / 1_000_000;
    const revenue = Number(r.revenue_usd);
    const roi = spend > 0 ? ((revenue - spend) / spend) * 100 : null;
    out.set(r.campaign_id, {
      campaign_id: r.campaign_id,
      name: r.name,
      status: r.status,
      spend: Number(spend.toFixed(2)),
      revenue: Number(revenue.toFixed(2)),
      profit: Number((revenue - spend).toFixed(2)),
      roi: roi == null ? null : Number(roi.toFixed(2)),
      impressions: Number(r.impressions),
      clicks: Number(r.clicks),
    });
  }
  return out;
}

// Trigger predicate. Deliberately narrow: a handful of well-typed
// operators over a fixed metric set. Easier to reason about and
// safer than eval'ing user JS.
function matches(metrics, filter, minSpend) {
  if (Number(metrics.spend || 0) < Number(minSpend || 0)) return false;
  if (!filter || typeof filter !== 'object') return true;
  const checks = [
    ['roi_lt', 'roi', (a, b) => a != null && a < b],
    ['roi_gt', 'roi', (a, b) => a != null && a > b],
    ['spend_gt', 'spend', (a, b) => a > b],
    ['spend_lt', 'spend', (a, b) => a < b],
    ['profit_lt', 'profit', (a, b) => a < b],
    ['impressions_lt', 'impressions', (a, b) => a < b],
  ];
  for (const [key, field, op] of checks) {
    if (filter[key] != null && !op(metrics[field], Number(filter[key]))) return false;
  }
  return true;
}

// Actions — every handler must be async and return the result blob.
async function actPauseCampaign(tenantId, camp, _params, ctx) {
  await ads.mutate({
    customerId: ctx.account.customer_id,
    accessToken: ctx.accessToken,
    loginCustomerId: ctx.account.parent_customer_id || undefined,
    resource: 'campaigns',
    operations: [{
      update: {
        resourceName: `customers/${ads.stripDashes(ctx.account.customer_id)}/campaigns/${camp.campaign_id}`,
        status: 'PAUSED',
      },
      updateMask: 'status',
    }],
  });
  return { paused: true };
}

async function actAdjustBudget(tenantId, camp, params, ctx) {
  const pct = Number(params.percent);
  if (!Number.isFinite(pct)) throw new Error('adjust_budget requires numeric percent');
  const { rows } = await pool.query(
    'SELECT daily_budget_micros FROM campaigns WHERE tenant_id = $1 AND campaign_id = $2',
    [tenantId, camp.campaign_id],
  );
  const current = rows[0]?.daily_budget_micros;
  if (!current) throw new Error('current daily_budget_micros unknown');
  const next = Math.max(1, Math.round(Number(current) * (1 + pct / 100)));
  // Budget resource on Ads is separate — this is a stub that would
  // resolve the campaign's budget resource_name via GAQL and mutate
  // the campaignBudget. Left as { note } for MVP; wired to Ads once
  // budgets integration is prioritised.
  return {
    proposed_next_micros: next,
    note: 'budget mutation stub — plug in campaignBudgets:mutate here',
  };
}

async function actNotify(_tenantId, camp, params) {
  console.log(`[rule-notify] campaign=${camp.campaign_id} channel=${params.channel} msg=${params.message}`);
  return { notified: true };
}

const ACTIONS = {
  pause_campaign: actPauseCampaign,
  adjust_budget:  actAdjustBudget,
  notify:         actNotify,
};

async function loadAccountForCampaign(tenantId, campaignId) {
  const { rows } = await pool.query(
    `SELECT g.customer_id, g.parent_customer_id, g.refresh_token
       FROM campaigns c JOIN google_accounts g ON g.id = c.google_account_id
      WHERE c.tenant_id = $1 AND c.campaign_id = $2`,
    [tenantId, campaignId],
  );
  return rows[0] || null;
}

// Main entry — evaluate every non-off rule for the tenant and record
// runs. Called on every sync completion and manually via
// POST /rules/:id/preview later.
async function evaluateTenantRules(tenantId, ruleFilter) {
  const filter = ruleFilter || {};
  const { rows: rules } = await pool.query(
    `SELECT * FROM rules
      WHERE tenant_id = $1 AND mode <> 'off'
        ${filter.rule_id ? 'AND id = $2' : ''}`,
    filter.rule_id ? [tenantId, filter.rule_id] : [tenantId],
  );

  const summary = [];
  for (const rule of rules) {
    const trigger = rule.body?.trigger || {};
    const actions = Array.isArray(rule.body?.actions) ? rule.body.actions : [];
    const metricsByCampaign = await loadCampaignMetrics(tenantId, trigger.window_days || 7);

    for (const metrics of metricsByCampaign.values()) {
      if (!matches(metrics, trigger.filter, trigger.min_spend_usd)) continue;

      const snapshot = { window_days: trigger.window_days || 7, metrics };
      if (rule.mode === 'dry_run') {
        await pool.query(
          `INSERT INTO rule_runs (tenant_id, rule_id, campaign_id, trigger_snapshot,
                                  proposed_actions, status)
           VALUES ($1, $2, $3, $4, $5, 'proposed')`,
          [tenantId, rule.id, metrics.campaign_id, snapshot, actions],
        );
        summary.push({ rule_id: rule.id, campaign_id: metrics.campaign_id, mode: 'dry_run' });
        continue;
      }
      // LIVE — execute actions right away.
      const account = await loadAccountForCampaign(tenantId, metrics.campaign_id);
      if (!account || !account.refresh_token) {
        await pool.query(
          `INSERT INTO rule_runs (tenant_id, rule_id, campaign_id, trigger_snapshot,
                                  proposed_actions, status, result)
           VALUES ($1, $2, $3, $4, $5, 'error', $6)`,
          [tenantId, rule.id, metrics.campaign_id, snapshot, actions,
           { error: 'account not connected' }],
        );
        continue;
      }
      const { accessToken } = await ads.refreshAccessToken(account.refresh_token);
      const ctx = { account, accessToken };
      const results = [];
      let hadError = false;
      for (const action of actions) {
        const handler = ACTIONS[action.type];
        if (!handler) {
          results.push({ type: action.type, error: 'unknown action type' });
          hadError = true;
          continue;
        }
        try {
          results.push({ type: action.type, ok: true, ...(await handler(tenantId, metrics, action, ctx)) });
        } catch (e) {
          results.push({ type: action.type, error: e.message });
          hadError = true;
        }
      }
      const status = hadError ? 'error' : 'applied';
      await pool.query(
        `INSERT INTO rule_runs (tenant_id, rule_id, campaign_id, trigger_snapshot,
                                proposed_actions, status, result, applied_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NULL)`,
        [tenantId, rule.id, metrics.campaign_id, snapshot, actions, status, { results }],
      );
      await pool.query(
        `INSERT INTO campaign_history (tenant_id, campaign_id, action, payload, actor)
          VALUES ($1, $2, 'rule_applied', $3, $4)`,
        [tenantId, metrics.campaign_id, { rule_id: rule.id, results }, `rule:${rule.id}`],
      );
      summary.push({ rule_id: rule.id, campaign_id: metrics.campaign_id, mode: 'live', status });
    }
  }
  return summary;
}

// Apply a proposed rule_run (dry_run → live-equivalent).
async function applyProposedRun(tenantId, runId, applyingUserId) {
  const { rows } = await pool.query(
    `SELECT * FROM rule_runs
      WHERE id = $1 AND tenant_id = $2 AND status = 'proposed'`,
    [runId, tenantId],
  );
  const run = rows[0];
  if (!run) throw Object.assign(new Error('run not found or not proposed'), { status: 404 });

  const account = await loadAccountForCampaign(tenantId, run.campaign_id);
  if (!account || !account.refresh_token) {
    await pool.query(
      `UPDATE rule_runs SET status = 'error', result = $2, updated_at = now() WHERE id = $1`,
      [runId, { error: 'account not connected' }],
    );
    throw Object.assign(new Error('account not connected'), { status: 400 });
  }

  const { accessToken } = await ads.refreshAccessToken(account.refresh_token);
  const ctx = { account, accessToken };
  const results = [];
  let hadError = false;
  const metrics = run.trigger_snapshot?.metrics || { campaign_id: run.campaign_id };
  for (const action of run.proposed_actions || []) {
    const handler = ACTIONS[action.type];
    if (!handler) {
      results.push({ type: action.type, error: 'unknown action type' });
      hadError = true;
      continue;
    }
    try {
      results.push({ type: action.type, ok: true, ...(await handler(tenantId, metrics, action, ctx)) });
    } catch (e) {
      results.push({ type: action.type, error: e.message });
      hadError = true;
    }
  }
  await pool.query(
    `UPDATE rule_runs
        SET status = $1, result = $2, applied_by = $3, updated_at = now()
      WHERE id = $4`,
    [hadError ? 'error' : 'applied', { results }, applyingUserId, runId],
  );
  await pool.query(
    `INSERT INTO campaign_history (tenant_id, campaign_id, action, payload, actor)
      VALUES ($1, $2, 'rule_applied', $3, $4)`,
    [tenantId, run.campaign_id, { rule_id: run.rule_id, run_id: runId, results },
     `user:${applyingUserId}`],
  );
  return { status: hadError ? 'error' : 'applied', results };
}

module.exports = { evaluateTenantRules, applyProposedRun, ACTIONS };
