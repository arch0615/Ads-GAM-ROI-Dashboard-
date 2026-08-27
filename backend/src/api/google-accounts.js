// Google Ads account management + OAuth callback.

const express = require('express');
const crypto = require('crypto');
const { pool } = require('../db/pool');
const { requireAuth, requireRole } = require('../lib/auth');
const ads = require('../lib/google-ads');

const router = express.Router({ mergeParams: true });

// OAuth state is a random nonce persisted in-memory. Ephemeral — a
// consent flow is a few seconds, and a lost state on restart just
// means the user tries again. Value stored is { tenantId, userId,
// expiresAt } so we know who to attach the resulting refresh_token to.
const oauthStates = new Map();
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

function pruneStates() {
  const now = Date.now();
  for (const [k, v] of oauthStates) if (v.expiresAt < now) oauthStates.delete(k);
}

// ---- LIST ----------------------------------------------------------------
router.get('/', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, customer_id, parent_customer_id, account_name, currency,
              is_mcc, status, last_synced_at, created_at
         FROM google_accounts
        WHERE tenant_id = $1
        ORDER BY is_mcc DESC, account_name NULLS LAST, customer_id`,
      [req.tenantId],
    );
    res.json(rows);
  } catch (e) { next(e); }
});

// ---- OAUTH START ---------------------------------------------------------
// Returns { url } so the frontend can window.open() it. Admins only —
// connecting new accounts is a privileged action.
router.get('/oauth-url', requireAuth, requireRole('admin', pool), (req, res, next) => {
  try {
    pruneStates();
    const state = crypto.randomBytes(24).toString('hex');
    oauthStates.set(state, {
      tenantId: req.tenantId,
      userId: req.user.id,
      expiresAt: Date.now() + OAUTH_STATE_TTL_MS,
    });
    res.json({ url: ads.buildAuthUrl(state) });
  } catch (e) { next(e); }
});

// ---- SYNC ONE ------------------------------------------------------------
// Enqueues an on-demand sync for one account. The actual sync worker
// lives in src/sync/google-ads.js and drains a queue; this endpoint
// just marks the account as due.
router.post('/:id/sync', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE google_accounts
          SET status = 'syncing'
        WHERE id = $1 AND tenant_id = $2
        RETURNING id, customer_id`,
      [req.params.id, req.tenantId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'account not found' });
    // Fire-and-forget — sync work happens in-process in the worker.
    const { syncGoogleAdsAccount } = require('../sync/google-ads');
    setImmediate(() => syncGoogleAdsAccount({ tenantId: req.tenantId, accountId: rows[0].id })
      .catch((e) => console.error('[sync] google_ads failed:', e.message)));
    res.json({ ok: true, account_id: rows[0].id });
  } catch (e) { next(e); }
});

// ---- DELETE --------------------------------------------------------------
router.delete('/:id', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM google_accounts WHERE id = $1 AND tenant_id = $2',
      [req.params.id, req.tenantId],
    );
    if (!rowCount) return res.status(404).json({ error: 'not found' });
    res.status(204).end();
  } catch (e) { next(e); }
});

// ---- OAUTH CALLBACK ------------------------------------------------------
// Mounted at /api/oauth/google-ads/callback (unauthenticated — the
// browser arrives here after Google's redirect and may not have our
// session cookie depending on SameSite). Auth is by state nonce.
async function oauthCallback(req, res) {
  try {
    const { code, state, error: oauthErr } = req.query;
    if (oauthErr) return res.status(400).send(`OAuth error: ${oauthErr}`);
    pruneStates();
    const entry = state && oauthStates.get(String(state));
    if (!entry) return res.status(400).send('Invalid or expired state');
    oauthStates.delete(String(state));

    const { refreshToken } = await ads.exchangeCode(String(code));
    const { accessToken } = await ads.refreshAccessToken(refreshToken);

    // Discover which accounts this refresh_token grants access to.
    const cids = await ads.listAccessibleCustomers(accessToken);
    if (cids.length === 0) {
      return res.status(400).send('This Google account has no accessible Ads customers.');
    }

    // For each customer, ask Ads for the customer's own descriptive
    // record + list of managed clients (if it's an MCC). We insert
    // MCCs first with is_mcc=true, then serving accounts pointing
    // back to their MCC via parent_customer_id.
    const inserted = [];
    for (const cid of cids) {
      const rows = await ads.gaqlSearch({
        customerId: cid,
        accessToken,
        query: `
          SELECT customer.id, customer.descriptive_name, customer.currency_code,
                 customer.manager, customer.time_zone
            FROM customer
        `,
      });
      const row = rows[0]?.customer;
      if (!row) continue;
      const isMcc = !!row.manager;
      await pool.query(
        `INSERT INTO google_accounts
            (tenant_id, customer_id, parent_customer_id, account_name,
             currency, is_mcc, refresh_token, status, last_synced_at)
          VALUES ($1, $2, NULL, $3, $4, $5, $6, 'connected', NULL)
          ON CONFLICT (tenant_id, customer_id)
          DO UPDATE SET refresh_token = EXCLUDED.refresh_token,
                        account_name  = EXCLUDED.account_name,
                        currency      = EXCLUDED.currency,
                        is_mcc        = EXCLUDED.is_mcc,
                        status        = 'connected'`,
        [entry.tenantId, String(row.id), row.descriptiveName || null,
         row.currencyCode || null, isMcc, refreshToken],
      );
      inserted.push({ cid: String(row.id), isMcc });
    }

    // If any of the connected accounts is an MCC, discover its child
    // serving accounts and insert those too, pointing back to the MCC.
    for (const { cid, isMcc } of inserted) {
      if (!isMcc) continue;
      const children = await ads.gaqlSearch({
        customerId: cid,
        accessToken,
        loginCustomerId: cid,
        query: `
          SELECT customer_client.id, customer_client.descriptive_name,
                 customer_client.currency_code, customer_client.manager,
                 customer_client.level
            FROM customer_client
           WHERE customer_client.level <= 1
        `,
      });
      for (const r of children) {
        const c = r.customerClient;
        if (!c || Number(c.level) === 0) continue; // 0 = the MCC itself
        if (c.manager) continue; // nested MCCs — skip; user re-runs OAuth per MCC
        await pool.query(
          `INSERT INTO google_accounts
             (tenant_id, customer_id, parent_customer_id, account_name,
              currency, is_mcc, refresh_token, status)
           VALUES ($1, $2, $3, $4, $5, false, $6, 'connected')
           ON CONFLICT (tenant_id, customer_id)
           DO UPDATE SET parent_customer_id = EXCLUDED.parent_customer_id,
                         account_name = EXCLUDED.account_name,
                         currency = EXCLUDED.currency,
                         refresh_token = EXCLUDED.refresh_token,
                         status = 'connected'`,
          [entry.tenantId, String(c.id), cid, c.descriptiveName || null,
           c.currencyCode || null, refreshToken],
        );
      }
    }

    // Redirect back to the SPA with a success marker.
    res.redirect('/integrations?connected=google-ads');
  } catch (e) {
    console.error('[oauth-callback] google-ads:', e);
    res.status(500).send('OAuth callback failed. Check server logs.');
  }
}

module.exports = router;
module.exports.oauthCallback = oauthCallback;
