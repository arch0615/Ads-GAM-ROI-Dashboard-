// /api/tenants/:tenantId/campaigns
//
// GET   /                     campaigns list with rollup metrics
// GET   /:campaignId           detail (header + daily series)
// GET   /:campaignId/history   audit trail
// PATCH /:campaignId           update target CPA / status
// POST  /:campaignId/restart   re-enable a paused campaign

const express = require('express');
const { pool } = require('../db/pool');
const { requireAuth, requireRole } = require('../lib/auth');
const ads = require('../lib/google-ads');

const router = express.Router({ mergeParams: true });

function isoDate(d) { return d.toISOString().slice(0, 10); }
function todayIso() { return isoDate(new Date()); }
function daysAgoIso(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return isoDate(d);
}

async function logHistory(client, tenantId, campaignId, action, payload, actor) {
  await client.query(
    `INSERT INTO campaign_history (tenant_id, campaign_id, action, payload, actor)
     VALUES ($1, $2, $3, $4, $5)`,
    [tenantId, campaignId, action, payload || {}, actor],
  );
}

// ---- LIST ---------------------------------------------------------------
// Returns one row per campaign with rollup metrics for the window.
// Cheap because both fact tables are pre-indexed on (tenant, campaign, date).
router.get('/', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from)) ? String(req.query.from) : daysAgoIso(6);
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to)) ? String(req.query.to) : todayIso();
  try {
    const { rows } = await pool.query(
      `WITH spend AS (
         SELECT campaign_id,
                SUM(cost_micros)::bigint AS cost_micros,
                SUM(impressions)::bigint AS impressions,
                SUM(clicks)::bigint      AS clicks,
                SUM(conversions)::numeric AS conversions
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
       SELECT c.campaign_id, c.name, c.status, c.channel_type,
              c.daily_budget_micros, c.target_cpa_micros,
              (COALESCE(s.cost_micros,0) / 1000000.0)::numeric(14,2)  AS spend,
              COALESCE(r.revenue_usd, 0)::numeric(14,2)               AS revenue,
              COALESCE(s.impressions, 0)                              AS impressions,
              COALESCE(s.clicks, 0)                                   AS clicks,
              COALESCE(s.conversions, 0)                              AS conversions,
              c.google_account_id
         FROM campaigns c
         LEFT JOIN spend   s ON s.campaign_id = c.campaign_id
         LEFT JOIN revenue r ON r.campaign_id = c.campaign_id
        WHERE c.tenant_id = $1
        ORDER BY (COALESCE(s.cost_micros, 0)) DESC, c.name`,
      [req.tenantId, from, to],
    );
    const withRoi = rows.map((row) => {
      const spend = Number(row.spend);
      const revenue = Number(row.revenue);
      return {
        ...row,
        spend,
        revenue,
        profit: Number((revenue - spend).toFixed(2)),
        roi: spend > 0 ? Number((((revenue - spend) / spend) * 100).toFixed(2)) : null,
      };
    });
    res.json({ from, to, campaigns: withRoi });
  } catch (e) { next(e); }
});

// ---- DETAIL -------------------------------------------------------------
router.get('/:campaignId', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  try {
    const { rows: c } = await pool.query(
      `SELECT campaign_id, name, status, channel_type,
              daily_budget_micros, target_cpa_micros, google_account_id
         FROM campaigns
        WHERE tenant_id = $1 AND campaign_id = $2`,
      [req.tenantId, req.params.campaignId],
    );
    if (!c[0]) return res.status(404).json({ error: 'campaign not found' });

    const from = daysAgoIso(29);
    const to = todayIso();
    const { rows: series } = await pool.query(
      `WITH spend AS (
         SELECT date::date AS d, SUM(cost_micros)::bigint AS c
           FROM daily_metrics
          WHERE tenant_id = $1 AND campaign_id = $2
            AND date BETWEEN $3::date AND $4::date
          GROUP BY date
       ),
       revenue AS (
         SELECT date::date AS d, SUM(revenue_usd)::numeric AS r
           FROM gam_campaign_revenue
          WHERE tenant_id = $1 AND campaign_id = $2
            AND date BETWEEN $3::date AND $4::date
          GROUP BY date
       )
       SELECT COALESCE(s.d, r.d) AS date,
              (COALESCE(s.c, 0) / 1000000.0)::numeric(14,2) AS spend,
              COALESCE(r.r, 0)::numeric(14,2)               AS revenue
         FROM spend s FULL OUTER JOIN revenue r ON r.d = s.d
         ORDER BY date`,
      [req.tenantId, req.params.campaignId, from, to],
    );
    const withRoi = series.map((row) => {
      const spend = Number(row.spend);
      const revenue = Number(row.revenue);
      return {
        date: row.date.toISOString().slice(0, 10),
        spend, revenue,
        profit: Number((revenue - spend).toFixed(2)),
        roi: spend > 0 ? Number((((revenue - spend) / spend) * 100).toFixed(2)) : null,
      };
    });
    res.json({ campaign: c[0], series: withRoi, from, to });
  } catch (e) { next(e); }
});

// ---- HISTORY ------------------------------------------------------------
router.get('/:campaignId/history', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, action, payload, actor, created_at
         FROM campaign_history
        WHERE tenant_id = $1 AND campaign_id = $2
        ORDER BY created_at DESC
        LIMIT 500`,
      [req.tenantId, req.params.campaignId],
    );
    res.json(rows);
  } catch (e) { next(e); }
});

// ---- PATCH: target CPA or status ---------------------------------------
// Writes to Google Ads via the REST mutate endpoint. On success we
// log to campaign_history and refresh the local campaign row.
router.patch('/:campaignId', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  const { target_cpa_micros, status } = req.body || {};
  if (target_cpa_micros == null && !status) {
    return res.status(400).json({ error: 'target_cpa_micros or status required' });
  }
  try {
    const { rows: cs } = await pool.query(
      `SELECT c.*, g.customer_id, g.parent_customer_id, g.refresh_token
         FROM campaigns c
         JOIN google_accounts g ON g.id = c.google_account_id
        WHERE c.tenant_id = $1 AND c.campaign_id = $2`,
      [req.tenantId, req.params.campaignId],
    );
    const c = cs[0];
    if (!c) return res.status(404).json({ error: 'campaign not found' });
    if (!c.refresh_token) return res.status(400).json({ error: 'account has no refresh_token' });

    const { accessToken } = await ads.refreshAccessToken(c.refresh_token);
    const updateMask = [];
    const campaignBody = {
      resourceName: `customers/${ads.stripDashes(c.customer_id)}/campaigns/${c.campaign_id}`,
    };
    if (target_cpa_micros != null) {
      campaignBody.targetCpa = { targetCpaMicros: String(target_cpa_micros) };
      updateMask.push('target_cpa.target_cpa_micros');
    }
    if (status) {
      const s = String(status).toUpperCase();
      if (!['ENABLED', 'PAUSED', 'REMOVED'].includes(s)) {
        return res.status(400).json({ error: 'invalid status' });
      }
      campaignBody.status = s;
      updateMask.push('status');
    }

    await ads.mutate({
      customerId: c.customer_id,
      accessToken,
      loginCustomerId: c.parent_customer_id || undefined,
      resource: 'campaigns',
      operations: [{ update: campaignBody, updateMask: updateMask.join(',') }],
    });

    // Reflect the change locally so the UI doesn't need to wait for
    // the next sync.
    const local = {};
    if (target_cpa_micros != null) local.target_cpa_micros = Number(target_cpa_micros);
    if (status) local.status = String(status).toUpperCase();
    const sets = Object.keys(local).map((k, i) => `${k} = $${i + 3}`).join(', ');
    const params = [req.tenantId, req.params.campaignId, ...Object.values(local)];
    await pool.query(
      `UPDATE campaigns SET ${sets}, updated_at = now()
         WHERE tenant_id = $1 AND campaign_id = $2`,
      params,
    );

    const client = await pool.connect();
    try {
      await logHistory(client, req.tenantId, req.params.campaignId,
        target_cpa_micros != null ? 'target_cpa_updated' : 'status_updated',
        local, `user:${req.user.id}`);
    } finally { client.release(); }

    res.json({ ok: true, updated: local });
  } catch (e) { next(e); }
});

// ---- RESTART ------------------------------------------------------------
// Convenience for the "Restart" button — just flips status → ENABLED
// via the PATCH above.
router.post('/:campaignId/restart', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  req.body = { status: 'ENABLED' };
  // reuse the PATCH handler
  const handler = router.stack.find((l) => l.route?.path === '/:campaignId' && l.route.methods.patch);
  return handler.route.stack[handler.route.stack.length - 1].handle(req, res, next);
});

module.exports = router;
