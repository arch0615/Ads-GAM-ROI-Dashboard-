// Placement Cleanup workflow.
//
// GET /candidates    URLs below the ROI cutoff, sorted worst first
// POST /negate       negate one or many URLs at Ads campaign level
// GET /actions       audit log of negations
// GET /settings      current cleanup config
// PUT /settings      update cleanup config

const express = require('express');
const { pool } = require('../db/pool');
const { requireAuth, requireRole } = require('../lib/auth');
const ads = require('../lib/google-ads');

const router = express.Router({ mergeParams: true });

function daysAgoIso(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

async function getSettings(tenantId) {
  const { rows } = await pool.query(
    `SELECT * FROM placement_cleanup_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  if (rows[0]) return rows[0];
  await pool.query(
    `INSERT INTO placement_cleanup_settings (tenant_id) VALUES ($1)
      ON CONFLICT (tenant_id) DO NOTHING`,
    [tenantId],
  );
  return {
    tenant_id: tenantId,
    min_spend_usd: 20,
    roi_cutoff_pct: -10,
    lookback_days: 7,
    auto_mode: false,
  };
}

// ---- CANDIDATES ---------------------------------------------------------
// For each (campaign, url) inside the window:
//   spend    = campaign's total spend × (url_impressions / campaign_impressions)
//              — attribution by impression share, since Ads doesn't give
//              us per-URL spend on the Display/YouTube surfaces
//   revenue  = gam_url_revenue.revenue_usd for that (url, utm_source)
//   roi      = (revenue - spend) / spend * 100
// Rows with spend < settings.min_spend_usd are dropped. Rows with
// roi >= settings.roi_cutoff_pct are dropped. Result sorted by roi asc.
router.get('/candidates', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  try {
    const settings = await getSettings(req.tenantId);
    const days = Number(req.query.days) || settings.lookback_days;
    const from = daysAgoIso(days - 1);
    const to = daysAgoIso(0);

    // Campaign-level totals for the attribution divisor
    const camp = await pool.query(
      `SELECT campaign_id,
              SUM(cost_micros)::bigint AS cost_micros,
              SUM(impressions)::bigint AS impressions
         FROM daily_metrics
        WHERE tenant_id = $1 AND date BETWEEN $2::date AND $3::date
        GROUP BY campaign_id`,
      [req.tenantId, from, to],
    );
    const campById = new Map(camp.rows.map((r) => [r.campaign_id, r]));

    // GAM URL revenue with the utm_campaign column populated
    const urls = await pool.query(
      `SELECT url, utm_source, utm_campaign,
              SUM(impressions)::bigint AS impressions,
              SUM(revenue_usd)::numeric AS revenue_usd
         FROM gam_url_revenue
        WHERE tenant_id = $1 AND date BETWEEN $2::date AND $3::date
          AND utm_campaign IS NOT NULL
        GROUP BY url, utm_source, utm_campaign
        ORDER BY revenue_usd`,
      [req.tenantId, from, to],
    );

    const out = [];
    for (const u of urls.rows) {
      const c = campById.get(u.utm_campaign);
      if (!c || !c.impressions || Number(c.impressions) === 0) continue;
      const share = Number(u.impressions) / Number(c.impressions);
      const spend = (Number(c.cost_micros) / 1_000_000) * share;
      const revenue = Number(u.revenue_usd);
      if (spend < Number(settings.min_spend_usd)) continue;
      const roi = spend > 0 ? ((revenue - spend) / spend) * 100 : 0;
      if (roi >= Number(settings.roi_cutoff_pct)) continue;
      out.push({
        campaign_id: u.utm_campaign,
        url: u.url,
        utm_source: u.utm_source,
        spend: Number(spend.toFixed(2)),
        revenue: Number(revenue.toFixed(2)),
        profit: Number((revenue - spend).toFixed(2)),
        roi: Number(roi.toFixed(2)),
        impressions: Number(u.impressions),
      });
    }
    out.sort((a, b) => a.roi - b.roi);
    res.json({ from, to, settings, candidates: out });
  } catch (e) { next(e); }
});

// ---- NEGATE -------------------------------------------------------------
// Body: { items: [{ campaign_id, url }, ...] }
// For each item: create a negative campaign criterion at Ads whose
// placement URL matches. Records a placement_actions row per item.
router.post('/negate', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  if (items.length === 0) return res.status(400).json({ error: 'items required' });

  // Group by campaign_id so we can batch mutates per Ads customer.
  const byCampaign = new Map();
  for (const it of items) {
    if (!it?.campaign_id || !it?.url) continue;
    if (!byCampaign.has(it.campaign_id)) byCampaign.set(it.campaign_id, []);
    byCampaign.get(it.campaign_id).push(it.url);
  }

  try {
    const results = [];
    for (const [campaignId, urls] of byCampaign) {
      const { rows: cs } = await pool.query(
        `SELECT c.google_account_id, g.customer_id, g.parent_customer_id, g.refresh_token
           FROM campaigns c
           JOIN google_accounts g ON g.id = c.google_account_id
          WHERE c.tenant_id = $1 AND c.campaign_id = $2`,
        [req.tenantId, campaignId],
      );
      const c = cs[0];
      if (!c) { results.push({ campaign_id: campaignId, error: 'campaign not found' }); continue; }
      if (!c.refresh_token) { results.push({ campaign_id: campaignId, error: 'no refresh_token' }); continue; }

      const { accessToken } = await ads.refreshAccessToken(c.refresh_token);
      // Ads campaignCriteria op — negate a Placement URL.
      const operations = urls.map((url) => ({
        create: {
          campaign: `customers/${ads.stripDashes(c.customer_id)}/campaigns/${campaignId}`,
          negative: true,
          placement: { url },
        },
      }));
      let response;
      try {
        response = await ads.mutate({
          customerId: c.customer_id,
          accessToken,
          loginCustomerId: c.parent_customer_id || undefined,
          resource: 'campaignCriteria',
          operations,
        });
      } catch (e) {
        results.push({ campaign_id: campaignId, error: e.message });
        continue;
      }

      // Record each URL in placement_actions, whether the API accepted
      // it or partialFailure kicked out an individual op.
      const partial = response.partialFailureError;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (let i = 0; i < urls.length; i += 1) {
          const url = urls[i];
          const perOpErr = partial?.details?.find?.(
            (d) => d?.errors?.some?.((e) => e?.location?.fieldPathElements?.some?.(
              (fp) => fp.index === i,
            )),
          );
          await client.query(
            `INSERT INTO placement_actions
                (tenant_id, campaign_id, url, action, actor, ads_response)
              VALUES ($1, $2, $3, 'negate', $4, $5)`,
            [req.tenantId, campaignId, url, `user:${req.user.id}`,
             perOpErr ? { error: perOpErr } : { ok: true }],
          );
          await client.query(
            `INSERT INTO campaign_history (tenant_id, campaign_id, action, payload, actor)
              VALUES ($1, $2, 'negated_placement', $3, $4)`,
            [req.tenantId, campaignId, { url, error: perOpErr || null }, `user:${req.user.id}`],
          );
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        results.push({ campaign_id: campaignId, error: e.message });
        continue;
      } finally { client.release(); }

      results.push({
        campaign_id: campaignId,
        negated: urls.length,
        partial_failure: !!partial,
      });
    }
    res.json({ ok: true, results });
  } catch (e) { next(e); }
});

// ---- ACTIONS LOG --------------------------------------------------------
router.get('/actions', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, campaign_id, url, action, actor, ads_response, created_at
         FROM placement_actions
        WHERE tenant_id = $1
        ORDER BY created_at DESC
        LIMIT 500`,
      [req.tenantId],
    );
    res.json(rows);
  } catch (e) { next(e); }
});

// ---- SETTINGS -----------------------------------------------------------
router.get('/settings', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  try { res.json(await getSettings(req.tenantId)); } catch (e) { next(e); }
});

router.put('/settings', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  const { min_spend_usd, roi_cutoff_pct, lookback_days, auto_mode } = req.body || {};
  try {
    await pool.query(
      `INSERT INTO placement_cleanup_settings
          (tenant_id, min_spend_usd, roi_cutoff_pct, lookback_days, auto_mode, updated_at)
        VALUES ($1, $2, $3, $4, $5, now())
        ON CONFLICT (tenant_id) DO UPDATE SET
          min_spend_usd  = COALESCE(EXCLUDED.min_spend_usd, placement_cleanup_settings.min_spend_usd),
          roi_cutoff_pct = COALESCE(EXCLUDED.roi_cutoff_pct, placement_cleanup_settings.roi_cutoff_pct),
          lookback_days  = COALESCE(EXCLUDED.lookback_days, placement_cleanup_settings.lookback_days),
          auto_mode      = COALESCE(EXCLUDED.auto_mode, placement_cleanup_settings.auto_mode),
          updated_at     = now()`,
      [req.tenantId, min_spend_usd ?? null, roi_cutoff_pct ?? null,
       lookback_days ?? null, auto_mode ?? null],
    );
    res.json(await getSettings(req.tenantId));
  } catch (e) { next(e); }
});

module.exports = router;
