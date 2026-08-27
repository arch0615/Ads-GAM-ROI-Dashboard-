// Background scheduler. Runs three loops on setInterval — no cron
// library needed, and the intervals stay tight enough that dashboard
// data always feels fresh.
//
//   sync loop        every SYNC_INTERVAL_MIN minutes: for each
//                    connected google_account and gam_account, run
//                    the sync worker. Sequential per-tenant to
//                    avoid hammering Google's rate limits.
//
//   rules loop       every RULES_INTERVAL_MIN minutes: for each
//                    tenant, evaluate active rules.
//
//   auto-cleanup     every AUTO_CLEANUP_MIN minutes: for each
//                    tenant with placement_cleanup_settings.auto_mode = true,
//                    negate current candidates via the placements
//                    module, actor='rule:auto_cleanup'.
//
// Each loop guards itself with a "running" flag so overlapping runs
// don't stack. Errors log but never crash the process.

const { pool } = require('../db/pool');
const { syncGoogleAdsAccount } = require('./google-ads');
const { syncGamAccount } = require('./gam');
const { evaluateTenantRules } = require('../lib/rules-engine');
const ads = require('../lib/google-ads');

const SYNC_INTERVAL_MIN = Number(process.env.SYNC_INTERVAL_MIN) || 20;
const RULES_INTERVAL_MIN = Number(process.env.RULES_INTERVAL_MIN) || 20;
const AUTO_CLEANUP_MIN = Number(process.env.AUTO_CLEANUP_MIN) || 60;

const state = { syncing: false, rules: false, cleaning: false };

// ---- SYNC LOOP ----------------------------------------------------------
async function runSyncLoop() {
  if (state.syncing) return;
  state.syncing = true;
  try {
    const { rows: goog } = await pool.query(
      `SELECT id, tenant_id FROM google_accounts
        WHERE status IN ('connected','error') AND is_mcc = false`,
    );
    for (const acc of goog) {
      try {
        await syncGoogleAdsAccount({ tenantId: acc.tenant_id, accountId: acc.id });
      } catch (e) {
        console.error(`[sched] google_ads ${acc.id}: ${e.message}`);
      }
    }
    const { rows: gam } = await pool.query(
      `SELECT id, tenant_id FROM gam_accounts WHERE status IN ('connected','error')`,
    );
    for (const acc of gam) {
      try {
        await syncGamAccount({ tenantId: acc.tenant_id, accountId: acc.id });
      } catch (e) {
        console.error(`[sched] gam ${acc.id}: ${e.message}`);
      }
    }
  } finally { state.syncing = false; }
}

// ---- RULES LOOP ---------------------------------------------------------
async function runRulesLoop() {
  if (state.rules) return;
  state.rules = true;
  try {
    const { rows: tenants } = await pool.query('SELECT id FROM tenants');
    for (const t of tenants) {
      try {
        await evaluateTenantRules(t.id);
      } catch (e) {
        console.error(`[sched] rules ${t.id}: ${e.message}`);
      }
    }
  } finally { state.rules = false; }
}

// ---- AUTO PLACEMENT CLEANUP --------------------------------------------
// Mirrors the /placements/candidates + /placements/negate path but
// runs in-process, so we don't take an HTTP round trip.
async function autoNegateForTenant(tenantId) {
  const { rows: s } = await pool.query(
    `SELECT * FROM placement_cleanup_settings
      WHERE tenant_id = $1 AND auto_mode = true`,
    [tenantId],
  );
  if (!s[0]) return { skipped: 'auto_mode_off' };
  const settings = s[0];
  const days = settings.lookback_days;
  const from = daysAgoIso(days - 1);
  const to = daysAgoIso(0);
  const camp = await pool.query(
    `SELECT campaign_id, SUM(cost_micros)::bigint AS cost_micros,
            SUM(impressions)::bigint AS impressions
       FROM daily_metrics
      WHERE tenant_id = $1 AND date BETWEEN $2::date AND $3::date
      GROUP BY campaign_id`,
    [tenantId, from, to],
  );
  const campById = new Map(camp.rows.map((r) => [r.campaign_id, r]));
  const urls = await pool.query(
    `SELECT url, utm_campaign,
            SUM(impressions)::bigint AS impressions,
            SUM(revenue_usd)::numeric AS revenue_usd
       FROM gam_url_revenue
      WHERE tenant_id = $1 AND date BETWEEN $2::date AND $3::date
        AND utm_campaign IS NOT NULL
      GROUP BY url, utm_campaign`,
    [tenantId, from, to],
  );
  const byCampaign = new Map();
  for (const u of urls.rows) {
    const c = campById.get(u.utm_campaign);
    if (!c || !Number(c.impressions)) continue;
    const share = Number(u.impressions) / Number(c.impressions);
    const spend = (Number(c.cost_micros) / 1_000_000) * share;
    const revenue = Number(u.revenue_usd);
    if (spend < Number(settings.min_spend_usd)) continue;
    const roi = spend > 0 ? ((revenue - spend) / spend) * 100 : 0;
    if (roi >= Number(settings.roi_cutoff_pct)) continue;
    if (!byCampaign.has(u.utm_campaign)) byCampaign.set(u.utm_campaign, []);
    byCampaign.get(u.utm_campaign).push(u.url);
  }
  const results = [];
  for (const [campaignId, urls] of byCampaign) {
    const { rows: cs } = await pool.query(
      `SELECT g.customer_id, g.parent_customer_id, g.refresh_token
         FROM campaigns c JOIN google_accounts g ON g.id = c.google_account_id
        WHERE c.tenant_id = $1 AND c.campaign_id = $2`,
      [tenantId, campaignId],
    );
    const acc = cs[0];
    if (!acc?.refresh_token) continue;
    try {
      const { accessToken } = await ads.refreshAccessToken(acc.refresh_token);
      await ads.mutate({
        customerId: acc.customer_id,
        accessToken,
        loginCustomerId: acc.parent_customer_id || undefined,
        resource: 'campaignCriteria',
        operations: urls.map((url) => ({
          create: {
            campaign: `customers/${ads.stripDashes(acc.customer_id)}/campaigns/${campaignId}`,
            negative: true,
            placement: { url },
          },
        })),
      });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const url of urls) {
          await client.query(
            `INSERT INTO placement_actions
                (tenant_id, campaign_id, url, action, actor, ads_response)
              VALUES ($1, $2, $3, 'negate', 'rule:auto_cleanup', $4)`,
            [tenantId, campaignId, url, { ok: true }],
          );
          await client.query(
            `INSERT INTO campaign_history (tenant_id, campaign_id, action, payload, actor)
              VALUES ($1, $2, 'negated_placement', $3, 'rule:auto_cleanup')`,
            [tenantId, campaignId, { url }],
          );
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally { client.release(); }
      results.push({ campaign_id: campaignId, negated: urls.length });
    } catch (e) {
      console.error(`[auto-cleanup] ${campaignId}: ${e.message}`);
    }
  }
  return { ok: true, results };
}

function daysAgoIso(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

async function runCleanupLoop() {
  if (state.cleaning) return;
  state.cleaning = true;
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT tenant_id FROM placement_cleanup_settings WHERE auto_mode = true`,
    );
    for (const t of rows) {
      try { await autoNegateForTenant(t.tenant_id); }
      catch (e) { console.error(`[sched] auto-cleanup ${t.tenant_id}: ${e.message}`); }
    }
  } finally { state.cleaning = false; }
}

// ---- START --------------------------------------------------------------
function start() {
  // Kick off after a small delay so migrations / bootstrap finish first.
  setTimeout(runSyncLoop, 30 * 1000).unref();
  setInterval(runSyncLoop, SYNC_INTERVAL_MIN * 60_000).unref();
  setInterval(runRulesLoop, RULES_INTERVAL_MIN * 60_000).unref();
  setInterval(runCleanupLoop, AUTO_CLEANUP_MIN * 60_000).unref();
  console.log(`[sched] started — sync=${SYNC_INTERVAL_MIN}m rules=${RULES_INTERVAL_MIN}m cleanup=${AUTO_CLEANUP_MIN}m`);
}

module.exports = { start, runSyncLoop, runRulesLoop, runCleanupLoop };
