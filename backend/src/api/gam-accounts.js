// GAM network management. Service-account JSON uploads as JSON body
// (not multipart) — the JSON is compact enough (< 3 KB) and it's
// simpler to handle than multer.

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pool } = require('../db/pool');
const { requireAuth, requireRole } = require('../lib/auth');

const router = express.Router({ mergeParams: true });

const SA_DIR = process.env.GAM_SERVICE_ACCOUNT_DIR || path.join(__dirname, '..', '..', 'data', 'gam');

function ensureSaDir() {
  if (!fs.existsSync(SA_DIR)) fs.mkdirSync(SA_DIR, { recursive: true, mode: 0o700 });
}

function isValidNetworkCode(code) {
  return /^\d{5,20}$/.test(String(code));
}

function isValidSaJson(obj) {
  return obj &&
    typeof obj.client_email === 'string' && obj.client_email.endsWith('.iam.gserviceaccount.com') &&
    typeof obj.private_key === 'string' && obj.private_key.includes('BEGIN PRIVATE KEY');
}

// ---- LIST ----------------------------------------------------------------
router.get('/', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, network_code, display_name, currency,
              service_account_email, status, last_synced_at, created_at
         FROM gam_accounts
        WHERE tenant_id = $1
        ORDER BY display_name NULLS LAST, network_code`,
      [req.tenantId],
    );
    res.json(rows);
  } catch (e) { next(e); }
});

// ---- CREATE --------------------------------------------------------------
// Body: { network_code, display_name?, currency?, service_account_json }
// service_account_json is the parsed JSON object of the SA key file.
router.post('/', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  try {
    const { network_code, display_name, currency, service_account_json } = req.body || {};
    if (!isValidNetworkCode(network_code)) {
      return res.status(400).json({ error: 'invalid network_code (5-20 digits)' });
    }
    if (!isValidSaJson(service_account_json)) {
      return res.status(400).json({ error: 'invalid service-account JSON (missing client_email or private_key)' });
    }
    ensureSaDir();
    const filename = `${req.tenantId}-${network_code}-${crypto.randomBytes(6).toString('hex')}.json`;
    const savedPath = path.join(SA_DIR, filename);
    fs.writeFileSync(savedPath, JSON.stringify(service_account_json), { mode: 0o600 });

    const { rows, rowCount } = await pool.query(
      `INSERT INTO gam_accounts
         (tenant_id, network_code, display_name, currency,
          service_account_email, service_account_path, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'connected')
       ON CONFLICT (tenant_id, network_code)
       DO UPDATE SET display_name          = EXCLUDED.display_name,
                     currency              = EXCLUDED.currency,
                     service_account_email = EXCLUDED.service_account_email,
                     service_account_path  = EXCLUDED.service_account_path,
                     status                = 'connected'
       RETURNING id, network_code, display_name, currency,
                 service_account_email, status, last_synced_at, created_at`,
      [
        req.tenantId,
        String(network_code),
        display_name || null,
        currency || null,
        service_account_json.client_email,
        savedPath,
      ],
    );
    res.status(201).json(rows[0]);
  } catch (e) { next(e); }
});

// ---- SYNC ONE ------------------------------------------------------------
router.post('/:id/sync', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE gam_accounts SET status = 'syncing'
        WHERE id = $1 AND tenant_id = $2 RETURNING id`,
      [req.params.id, req.tenantId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'account not found' });
    const { syncGamAccount } = require('../sync/gam');
    setImmediate(() => syncGamAccount({ tenantId: req.tenantId, accountId: rows[0].id })
      .catch((e) => console.error('[sync] gam failed:', e.message)));
    res.json({ ok: true, account_id: rows[0].id });
  } catch (e) { next(e); }
});

// ---- DELETE --------------------------------------------------------------
router.delete('/:id', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT service_account_path FROM gam_accounts WHERE id = $1 AND tenant_id = $2',
      [req.params.id, req.tenantId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'not found' });
    if (rows[0].service_account_path && fs.existsSync(rows[0].service_account_path)) {
      try { fs.unlinkSync(rows[0].service_account_path); } catch { /* ignore */ }
    }
    await pool.query('DELETE FROM gam_accounts WHERE id = $1', [req.params.id]);
    res.status(204).end();
  } catch (e) { next(e); }
});

module.exports = router;
