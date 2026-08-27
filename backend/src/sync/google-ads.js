// Google Ads sync worker. Pulls campaign catalog + daily spend metrics
// for each connected account. Idempotent — ON CONFLICT DO UPDATE
// everywhere, so re-running the same window overwrites cleanly.
//
// Backfill window: 3 days by default (today + previous 2). Widened
// via the { fromDate, toDate } args when a caller wants a bigger
// range (e.g. first-time connect).

const { pool } = require('../db/pool');
const ads = require('../lib/google-ads');

function ymd(d) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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

// ---- CAMPAIGNS -----------------------------------------------------------
// Refresh the campaign catalog for one serving account. GAQL against
// the campaign view, one row per campaign, no metrics here — the
// catalog + metrics live in separate tables.
async function syncCampaignCatalog({ accessToken, account }) {
  const rows = await ads.gaqlSearch({
    customerId: account.customer_id,
    accessToken,
    loginCustomerId: account.parent_customer_id || undefined,
    query: `
      SELECT campaign.id, campaign.name, campaign.status,
             campaign.advertising_channel_type,
             campaign_budget.amount_micros,
             campaign.target_cpa.target_cpa_micros
        FROM campaign
       WHERE campaign.status IN ('ENABLED', 'PAUSED', 'REMOVED')
    `,
  });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const r of rows) {
      const c = r.campaign;
      const b = r.campaignBudget;
      await client.query(
        `INSERT INTO campaigns
            (tenant_id, google_account_id, campaign_id, name, status,
             channel_type, daily_budget_micros, target_cpa_micros, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
          ON CONFLICT (tenant_id, campaign_id)
          DO UPDATE SET google_account_id    = EXCLUDED.google_account_id,
                        name                 = EXCLUDED.name,
                        status               = EXCLUDED.status,
                        channel_type         = EXCLUDED.channel_type,
                        daily_budget_micros  = EXCLUDED.daily_budget_micros,
                        target_cpa_micros    = EXCLUDED.target_cpa_micros,
                        updated_at           = now()`,
        [
          account.tenant_id,
          account.id,
          String(c.id),
          c.name || null,
          c.status || null,
          c.advertisingChannelType || null,
          b?.amountMicros ? Number(b.amountMicros) : null,
          c.targetCpa?.targetCpaMicros ? Number(c.targetCpa.targetCpaMicros) : null,
        ],
      );
    }
    await client.query('COMMIT');
    return rows.length;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// ---- DAILY METRICS -------------------------------------------------------
async function syncDailyMetrics({ accessToken, account, fromDate, toDate }) {
  const rows = await ads.gaqlSearch({
    customerId: account.customer_id,
    accessToken,
    loginCustomerId: account.parent_customer_id || undefined,
    query: `
      SELECT campaign.id, segments.date,
             metrics.impressions, metrics.clicks,
             metrics.conversions, metrics.cost_micros
        FROM campaign
       WHERE segments.date BETWEEN '${fromDate}' AND '${toDate}'
    `,
  });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const r of rows) {
      const c = r.campaign;
      const s = r.segments;
      const m = r.metrics || {};
      await client.query(
        `INSERT INTO daily_metrics
            (tenant_id, google_account_id, campaign_id, date,
             impressions, clicks, conversions, cost_micros, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
          ON CONFLICT (tenant_id, google_account_id, campaign_id, date)
          DO UPDATE SET impressions = EXCLUDED.impressions,
                        clicks      = EXCLUDED.clicks,
                        conversions = EXCLUDED.conversions,
                        cost_micros = EXCLUDED.cost_micros,
                        updated_at  = now()`,
        [
          account.tenant_id, account.id, String(c.id), s.date,
          Number(m.impressions || 0),
          Number(m.clicks || 0),
          Number(m.conversions || 0),
          Number(m.costMicros || 0),
        ],
      );
    }
    await client.query('COMMIT');
    return rows.length;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// ---- ENTRY POINT ---------------------------------------------------------
// Called from the /:id/sync route (setImmediate) and from the cron
// scheduler. args.accountId = a single google_accounts row's UUID.
// args.days = how far back to backfill (default 3). Serving accounts
// only — MCCs have no metrics of their own.
async function syncGoogleAdsAccount({ tenantId, accountId, days = 3 }) {
  const { rows } = await pool.query(
    'SELECT * FROM google_accounts WHERE id = $1 AND tenant_id = $2',
    [accountId, tenantId],
  );
  const account = rows[0];
  if (!account) throw new Error('account not found');
  if (account.is_mcc) {
    // MCCs are catalog-only. Nothing to sync spend-wise; return.
    await pool.query(
      'UPDATE google_accounts SET status = $1, last_synced_at = now() WHERE id = $2',
      ['connected', accountId],
    );
    return { skipped: 'mcc' };
  }
  if (!account.refresh_token) {
    throw new Error('account has no refresh_token');
  }

  const client = await pool.connect();
  try {
    await markSyncState(client, tenantId, 'google_ads', account.customer_id, 'running');
  } finally { client.release(); }

  let campaignsN = 0;
  let metricsN = 0;
  try {
    const { accessToken } = await ads.refreshAccessToken(account.refresh_token);
    campaignsN = await syncCampaignCatalog({ accessToken, account });
    metricsN = await syncDailyMetrics({
      accessToken,
      account,
      fromDate: daysAgoUtc(days - 1),
      toDate: todayUtc(),
    });
    const c = await pool.connect();
    try {
      await c.query(
        'UPDATE google_accounts SET status = $1, last_synced_at = now() WHERE id = $2',
        ['connected', accountId],
      );
      await markSyncState(c, tenantId, 'google_ads', account.customer_id, 'ok', null);
    } finally { c.release(); }
    return { ok: true, campaigns: campaignsN, metrics: metricsN };
  } catch (e) {
    const c = await pool.connect();
    try {
      await c.query(
        'UPDATE google_accounts SET status = $1 WHERE id = $2',
        ['error', accountId],
      );
      await markSyncState(c, tenantId, 'google_ads', account.customer_id, 'error', e.message);
    } finally { c.release(); }
    throw e;
  }
}

module.exports = { syncGoogleAdsAccount };
