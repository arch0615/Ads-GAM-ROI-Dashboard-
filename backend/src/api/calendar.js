// GET /api/tenants/:tenantId/calendar
//
// Financial calendar. Returns daily rollup of Ads spend vs GAM
// revenue for the filter window. This is the primary Ads × GAM join.
//
// Query params:
//   from                  ISO date (default: today - 6)
//   to                    ISO date (default: today)
//   google_account_id     optional filter
//   campaign_id           optional filter
//
// Response:
//   { totals: { spend, revenue, profit, roi },
//     days:   [ { date, spend, revenue, profit, roi }, ... ] }
//
// Attribution join: (tenant_id, campaign_id, date) between
// daily_metrics (Ads spend) and gam_campaign_revenue (GAM revenue via
// utm_campaign={campaignid}). Cost is stored in micros — we divide by
// 1e6 for USD dollars.
//
// ROI = (revenue - spend) / spend, expressed as a percent to two dp.
// Days with zero spend get roi = NULL rather than dividing by zero.

const express = require('express');
const { pool } = require('../db/pool');
const { requireAuth, requireRole } = require('../lib/auth');

const router = express.Router({ mergeParams: true });

function isoDate(d) { return d.toISOString().slice(0, 10); }
function todayIso() { return isoDate(new Date()); }
function daysAgoIso(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return isoDate(d);
}

router.get('/', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from)) ? String(req.query.from) : daysAgoIso(6);
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to)) ? String(req.query.to) : todayIso();
  const params = [req.tenantId, from, to];
  const filters = [];
  if (req.query.google_account_id) {
    params.push(req.query.google_account_id);
    filters.push(`m.google_account_id = $${params.length}`);
  }
  if (req.query.campaign_id) {
    params.push(String(req.query.campaign_id));
    filters.push(`m.campaign_id = $${params.length}`);
  }
  const filterSql = filters.length ? `AND ${filters.join(' AND ')}` : '';

  const sql = `
    WITH spend AS (
      SELECT date::date AS d,
             SUM(cost_micros)::bigint AS cost_micros
        FROM daily_metrics m
       WHERE m.tenant_id = $1
         AND m.date BETWEEN $2::date AND $3::date
         ${filterSql}
       GROUP BY date
    ),
    revenue AS (
      SELECT r.date::date AS d,
             SUM(r.revenue_usd)::numeric AS revenue_usd
        FROM gam_campaign_revenue r
       WHERE r.tenant_id = $1
         AND r.date BETWEEN $2::date AND $3::date
         ${req.query.campaign_id ? `AND r.campaign_id = $${params.length}` : ''}
       GROUP BY r.date
    )
    SELECT COALESCE(s.d, r.d) AS date,
           (COALESCE(s.cost_micros, 0) / 1000000.0)::numeric(14,2) AS spend,
           COALESCE(r.revenue_usd, 0)::numeric(14,2)               AS revenue
      FROM spend s
      FULL OUTER JOIN revenue r ON r.d = s.d
     ORDER BY date;
  `;

  try {
    const { rows } = await pool.query(sql, params);
    const days = rows.map((row) => {
      const spend = Number(row.spend);
      const revenue = Number(row.revenue);
      const profit = Number((revenue - spend).toFixed(2));
      const roi = spend > 0 ? Number((((revenue - spend) / spend) * 100).toFixed(2)) : null;
      return { date: row.date.toISOString().slice(0, 10), spend, revenue, profit, roi };
    });
    const totals = days.reduce(
      (a, d) => ({ spend: a.spend + d.spend, revenue: a.revenue + d.revenue }),
      { spend: 0, revenue: 0 },
    );
    totals.spend = Number(totals.spend.toFixed(2));
    totals.revenue = Number(totals.revenue.toFixed(2));
    totals.profit = Number((totals.revenue - totals.spend).toFixed(2));
    totals.roi = totals.spend > 0
      ? Number((((totals.revenue - totals.spend) / totals.spend) * 100).toFixed(2))
      : null;
    res.json({ from, to, totals, days });
  } catch (e) { next(e); }
});

module.exports = router;
