// Traffic Manager routes: rule CRUD + review queue + apply/dismiss.

const express = require('express');
const { pool } = require('../db/pool');
const { requireAuth, requireRole } = require('../lib/auth');
const engine = require('../lib/rules-engine');

const router = express.Router({ mergeParams: true });

const VALID_MODES = new Set(['off', 'dry_run', 'live']);
const VALID_ACTIONS = new Set(Object.keys(engine.ACTIONS));

function validateBody(body) {
  if (!body || typeof body !== 'object') return 'body required';
  const t = body.trigger;
  if (!t || typeof t !== 'object') return 'trigger required';
  if (t.window_days != null && !(Number.isInteger(t.window_days) && t.window_days >= 1 && t.window_days <= 30)) {
    return 'trigger.window_days must be 1..30';
  }
  const a = body.actions;
  if (!Array.isArray(a) || a.length === 0) return 'actions must be a non-empty array';
  for (const step of a) {
    if (!step || typeof step !== 'object' || !VALID_ACTIONS.has(step.type)) {
      return `unknown action type: ${step?.type}`;
    }
  }
  return null;
}

// ---- CRUD ---------------------------------------------------------------
router.get('/', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, mode, body, created_at, updated_at
         FROM rules WHERE tenant_id = $1 ORDER BY updated_at DESC`,
      [req.tenantId],
    );
    res.json(rows);
  } catch (e) { next(e); }
});

router.post('/', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  const { name, mode, body } = req.body || {};
  if (!name) return res.status(400).json({ error: 'name required' });
  if (!VALID_MODES.has(mode)) return res.status(400).json({ error: 'invalid mode' });
  const err = validateBody(body);
  if (err) return res.status(400).json({ error: err });
  try {
    const { rows } = await pool.query(
      `INSERT INTO rules (tenant_id, name, mode, body, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, name, mode, body, created_at, updated_at`,
      [req.tenantId, name, mode, body, req.user.id],
    );
    res.status(201).json(rows[0]);
  } catch (e) { next(e); }
});

router.patch('/:id', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  const patches = [];
  const args = [req.tenantId, req.params.id];
  if (req.body?.name != null) { patches.push(`name = $${args.length + 1}`); args.push(req.body.name); }
  if (req.body?.mode != null) {
    if (!VALID_MODES.has(req.body.mode)) return res.status(400).json({ error: 'invalid mode' });
    patches.push(`mode = $${args.length + 1}`); args.push(req.body.mode);
  }
  if (req.body?.body != null) {
    const err = validateBody(req.body.body);
    if (err) return res.status(400).json({ error: err });
    patches.push(`body = $${args.length + 1}`); args.push(req.body.body);
  }
  if (patches.length === 0) return res.status(400).json({ error: 'nothing to update' });
  patches.push('updated_at = now()');
  try {
    const { rows } = await pool.query(
      `UPDATE rules SET ${patches.join(', ')}
        WHERE tenant_id = $1 AND id = $2
        RETURNING id, name, mode, body, created_at, updated_at`,
      args,
    );
    if (!rows[0]) return res.status(404).json({ error: 'not found' });
    res.json(rows[0]);
  } catch (e) { next(e); }
});

router.delete('/:id', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  try {
    const { rowCount } = await pool.query(
      'DELETE FROM rules WHERE tenant_id = $1 AND id = $2',
      [req.tenantId, req.params.id],
    );
    if (!rowCount) return res.status(404).json({ error: 'not found' });
    res.status(204).end();
  } catch (e) { next(e); }
});

// ---- PREVIEW ------------------------------------------------------------
// One-shot dry evaluation of a specific rule against current metrics
// without saving rule_runs. Useful for the create-rule form's
// "preview matches" button.
router.post('/:id/preview', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT id, body FROM rules WHERE tenant_id = $1 AND id = $2',
      [req.tenantId, req.params.id],
    );
    const rule = rows[0];
    if (!rule) return res.status(404).json({ error: 'not found' });
    // Cheap: reuse evaluate with rule_id filter but wrap in a
    // transaction we roll back so no rule_runs land.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const summary = await engine.evaluateTenantRules(req.tenantId, { rule_id: rule.id });
      await client.query('ROLLBACK');
      res.json({ matches: summary.filter((s) => s.rule_id === rule.id) });
    } finally { client.release(); }
  } catch (e) { next(e); }
});

// ---- REVIEW QUEUE -------------------------------------------------------
router.get('/runs', requireAuth, requireRole('employee', pool), async (req, res, next) => {
  const status = req.query.status || 'proposed';
  try {
    const { rows } = await pool.query(
      `SELECT rr.id, rr.rule_id, r.name AS rule_name, rr.campaign_id, c.name AS campaign_name,
              rr.trigger_snapshot, rr.proposed_actions, rr.status, rr.result,
              rr.applied_by, rr.created_at, rr.updated_at
         FROM rule_runs rr
         JOIN rules r ON r.id = rr.rule_id
         LEFT JOIN campaigns c ON c.tenant_id = rr.tenant_id AND c.campaign_id = rr.campaign_id
        WHERE rr.tenant_id = $1 AND rr.status = $2
        ORDER BY rr.created_at DESC LIMIT 500`,
      [req.tenantId, status],
    );
    res.json(rows);
  } catch (e) { next(e); }
});

router.post('/runs/:id/apply', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  try {
    const out = await engine.applyProposedRun(req.tenantId, req.params.id, req.user.id);
    res.json(out);
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

router.post('/runs/:id/dismiss', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  try {
    const { rowCount } = await pool.query(
      `UPDATE rule_runs SET status = 'dismissed', updated_at = now()
        WHERE tenant_id = $1 AND id = $2 AND status = 'proposed'`,
      [req.tenantId, req.params.id],
    );
    if (!rowCount) return res.status(404).json({ error: 'not found or not proposed' });
    res.status(204).end();
  } catch (e) { next(e); }
});

module.exports = router;
