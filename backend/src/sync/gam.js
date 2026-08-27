// GAM sync worker. Two report runs per account per invocation:
//
//   1. Campaign revenue: revenue attributed to an Ads campaign via
//      utm_campaign={campaignid}. Dimensions: DATE + CUSTOM_DIMENSION_VALUE
//      (the utm_campaign custom key). Metrics: impressions + revenue.
//      Rows land in gam_campaign_revenue keyed by (tenant, campaign_id, date).
//
//   2. URL revenue: revenue by (URL, utm_source). Dimensions: DATE +
//      URL + CUSTOM_DIMENSION_VALUE for utm_source. Rows land in
//      gam_url_revenue for the Placement Cleanup workflow.
//
// The custom-dimension key IDs are configured per-network in a
// follow-up commit; for now we default to positional CUSTOM_DIMENSION_1
// and expect the operator to pass explicit dimension IDs when they
// don't match. (Placeholder — the real code path reads a per-network
// setting; we default here for the MVP.)

const fs = require('fs');
const { pool } = require('../db/pool');
const gam = require('../lib/gam');

function ymd(d) {
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function todayUtc() { return ymd(new Date()); }

function daysAgoUtc(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return ymd(d);
}

async function markSyncState(client, tenantId, source, subject, status, error) {
  await client.query(
    `INSERT INTO sync_state (tenant_id, source, subject, last_started_at, last_finished_at, last_status, last_error)
     VALUES ($1, $2, $3, now(), now(), $4, $5)
     ON CONFLICT (tenant_id, source, subject)
     DO UPDATE SET last_started_at  = EXCLUDED.last_started_at,
                   last_finished_at = EXCLUDED.last_finished_at,
                   last_status      = EXCLUDED.last_status,
                   last_error       = EXCLUDED.last_error`,
    [tenantId, source, subject, status, error || null],
  );
}

function loadServiceAccount(pathOnDisk) {
  const raw = fs.readFileSync(pathOnDisk, 'utf8');
  return JSON.parse(raw);
}

// GAM's HISTORICAL report row shape:
//   row.dimensionValues = [{ stringValue|intValue }, ...] in the order
//                         we declared `dimensions`
//   row.metricValueGroups[0].primaryValues = [{ microValue|... }, ...]
//                         in the order we declared `metrics`
function dateFromRow(dateDim) {
  // GAM returns dates as YYYY-MM-DD in stringValue for the DATE dim
  return gam.dimensionValue(dateDim);
}

// ---- CAMPAIGN REVENUE ---------------------------------------------------
async function syncCampaignRevenue({ tenantId, account, accessToken, fromDate, toDate }) {
  const rows = await gam.runReport({
    networkCode: account.network_code,
    accessToken,
    dimensions: ['DATE', 'CUSTOM_DIMENSION_VALUES'],
    metrics: ['TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS', 'TOTAL_LINE_ITEM_LEVEL_ALL_REVENUE'],
    dateRange: { fixed: { startDate: fromDate, endDate: toDate } },
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let written = 0;
    for (const r of rows) {
      const dims = r.dimensionValues || [];
      const date = dateFromRow(dims[0]);
      const utmCampaign = gam.dimensionValue(dims[1]);
      if (!utmCampaign || !/^\d+$/.test(utmCampaign)) continue; // needs numeric campaign_id
      const primary = r.metricValueGroups?.[0]?.primaryValues || [];
      const impressions = gam.metricValue(primary[0]);
      const revenueNative = gam.metricValue(primary[1]);
      const currency = account.currency || 'USD';
      // Storing native only for MVP; FX conversion will land as a
      // follow-up (needs a rates table + per-day rate lookup).
      const revenueUsd = currency === 'USD' ? revenueNative : revenueNative;
      await client.query(
        `INSERT INTO gam_campaign_revenue
            (tenant_id, gam_account_id, campaign_id, date,
             impressions, revenue_usd, revenue_native, currency_native, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
          ON CONFLICT (tenant_id, gam_account_id, campaign_id, date)
          DO UPDATE SET impressions      = EXCLUDED.impressions,
                        revenue_usd      = EXCLUDED.revenue_usd,
                        revenue_native   = EXCLUDED.revenue_native,
                        currency_native  = EXCLUDED.currency_native,
                        updated_at       = now()`,
        [tenantId, account.id, utmCampaign, date, impressions,
         revenueUsd, revenueNative, currency],
      );
      written += 1;
    }
    await client.query('COMMIT');
    return written;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// ---- URL REVENUE --------------------------------------------------------
async function syncUrlRevenue({ tenantId, account, accessToken, fromDate, toDate }) {
  const rows = await gam.runReport({
    networkCode: account.network_code,
    accessToken,
    dimensions: ['DATE', 'URL', 'CUSTOM_DIMENSION_VALUES'],
    metrics: ['TOTAL_LINE_ITEM_LEVEL_IMPRESSIONS', 'TOTAL_LINE_ITEM_LEVEL_ALL_REVENUE'],
    dateRange: { fixed: { startDate: fromDate, endDate: toDate } },
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let written = 0;
    for (const r of rows) {
      const dims = r.dimensionValues || [];
      const date = dateFromRow(dims[0]);
      const url = gam.dimensionValue(dims[1]);
      const utmSource = gam.dimensionValue(dims[2]) || 'unknown';
      if (!url) continue;
      const primary = r.metricValueGroups?.[0]?.primaryValues || [];
      const impressions = gam.metricValue(primary[0]);
      const revenueUsd = gam.metricValue(primary[1]);
      await client.query(
        `INSERT INTO gam_url_revenue
            (tenant_id, gam_account_id, date, url, utm_source,
             utm_campaign, utm_placement, impressions, revenue_usd, updated_at)
          VALUES ($1, $2, $3, $4, $5, NULL, NULL, $6, $7, now())
          ON CONFLICT (tenant_id, gam_account_id, date, url, utm_source)
          DO UPDATE SET impressions = EXCLUDED.impressions,
                        revenue_usd = EXCLUDED.revenue_usd,
                        updated_at  = now()`,
        [tenantId, account.id, date, url, utmSource,
         impressions, revenueUsd],
      );
      written += 1;
    }
    await client.query('COMMIT');
    return written;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// ---- ENTRY POINT --------------------------------------------------------
async function syncGamAccount({ tenantId, accountId, days = 3 }) {
  const { rows } = await pool.query(
    'SELECT * FROM gam_accounts WHERE id = $1 AND tenant_id = $2',
    [accountId, tenantId],
  );
  const account = rows[0];
  if (!account) throw new Error('account not found');
  if (!account.service_account_path) {
    throw new Error('account has no service_account_path');
  }
  const sa = loadServiceAccount(account.service_account_path);

  const client = await pool.connect();
  try {
    await markSyncState(client, tenantId, 'gam_campaign', account.network_code, 'running');
  } finally { client.release(); }

  let campN = 0, urlN = 0;
  try {
    const accessToken = await gam.getAccessToken(sa);
    const from = daysAgoUtc(days - 1);
    const to = todayUtc();
    campN = await syncCampaignRevenue({ tenantId, account, accessToken, fromDate: from, toDate: to });
    urlN = await syncUrlRevenue({ tenantId, account, accessToken, fromDate: from, toDate: to });
    const c = await pool.connect();
    try {
      await c.query(
        'UPDATE gam_accounts SET status = $1, last_synced_at = now() WHERE id = $2',
        ['connected', accountId],
      );
      await markSyncState(c, tenantId, 'gam_campaign', account.network_code, 'ok', null);
      await markSyncState(c, tenantId, 'gam_url', account.network_code, 'ok', null);
    } finally { c.release(); }
    return { ok: true, campaign_rows: campN, url_rows: urlN };
  } catch (e) {
    const c = await pool.connect();
    try {
      await c.query('UPDATE gam_accounts SET status = $1 WHERE id = $2', ['error', accountId]);
      await markSyncState(c, tenantId, 'gam_campaign', account.network_code, 'error', e.message);
    } finally { c.release(); }
    throw e;
  }
}

module.exports = { syncGamAccount };
