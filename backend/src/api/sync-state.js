// /api/tenants/:tenantId/sync-state — freshness badges for the UI.

const express = require('express');
const { pool } = require('../db/pool');
const { requireAuth, requireRole } = require('../lib/auth');

const router = express.Router({ mergeParams: true });

router.get('/', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT source, subject, last_started_at, last_finished_at,
              last_status, last_error
         FROM sync_state
        WHERE tenant_id = $1
        ORDER BY source, subject`,
      [req.tenantId],
    );
    res.json(rows);
  } catch (e) { next(e); }
});

module.exports = router;
