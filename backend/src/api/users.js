// /api/tenants/:tenantId/users — user management within a tenant.
// Only admins and owners can list/create/update/delete. Owners cannot
// be demoted or removed if they are the last owner of the tenant.

const express = require('express');
const bcrypt = require('bcryptjs');
const { pool } = require('../db/pool');
const { requireAuth, requireRole } = require('../lib/auth');

const router = express.Router({ mergeParams: true });

const USERNAME_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_ROLES = new Set(['owner', 'admin', 'employee']);

async function countOwners(tenantId) {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n
       FROM tenant_members
      WHERE tenant_id = $1 AND role = 'owner'`,
    [tenantId],
  );
  return rows[0]?.n ?? 0;
}

// GET  /api/tenants/:tenantId/users
router.get('/', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.display_name, u.last_login_at, m.role, m.created_at
         FROM tenant_members m
         JOIN users u ON u.id = m.user_id
        WHERE m.tenant_id = $1
        ORDER BY m.role DESC, u.email`,
      [req.tenantId],
    );
    res.json(rows);
  } catch (e) { next(e); }
});

// POST /api/tenants/:tenantId/users
// Creates a new user (if the email is unknown) and attaches them to
// the tenant at the given role. If the email already exists, just
// attaches the existing user — the password field is ignored in that
// case.
router.post('/', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  const { email, password, display_name, role } = req.body || {};
  if (!email || !USERNAME_RE.test(String(email))) {
    return res.status(400).json({ error: 'valid email required' });
  }
  const roleClean = VALID_ROLES.has(role) ? role : 'employee';
  // Only an owner can create another owner.
  if (roleClean === 'owner' && req.tenantRole !== 'owner') {
    return res.status(403).json({ error: 'only an owner can create another owner' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const emailNorm = String(email).toLowerCase().trim();
    let userId;
    const found = await client.query('SELECT id FROM users WHERE email = $1', [emailNorm]);
    if (found.rows[0]) {
      userId = found.rows[0].id;
    } else {
      if (!password || String(password).length < 8) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'password of 8+ chars required for new user' });
      }
      const hash = bcrypt.hashSync(String(password), 10);
      const created = await client.query(
        `INSERT INTO users (email, password_hash, display_name)
         VALUES ($1, $2, $3) RETURNING id`,
        [emailNorm, hash, display_name || null],
      );
      userId = created.rows[0].id;
    }
    await client.query(
      `INSERT INTO tenant_members (tenant_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [req.tenantId, userId, roleClean],
    );
    await client.query('COMMIT');
    res.status(201).json({ user_id: userId, role: roleClean });
  } catch (e) {
    await client.query('ROLLBACK');
    next(e);
  } finally {
    client.release();
  }
});

// PATCH /api/tenants/:tenantId/users/:userId  { role?, password? }
router.patch('/:userId', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  const { role, password } = req.body || {};
  const { userId } = req.params;

  try {
    const existing = await pool.query(
      'SELECT role FROM tenant_members WHERE tenant_id = $1 AND user_id = $2',
      [req.tenantId, userId],
    );
    if (!existing.rows[0]) return res.status(404).json({ error: 'user not in tenant' });

    if (role) {
      if (!VALID_ROLES.has(role)) return res.status(400).json({ error: 'invalid role' });
      if (existing.rows[0].role === 'owner' && role !== 'owner') {
        // Prevent removing the last owner.
        if ((await countOwners(req.tenantId)) <= 1) {
          return res.status(400).json({ error: 'cannot demote the last owner' });
        }
      }
      if (role === 'owner' && req.tenantRole !== 'owner') {
        return res.status(403).json({ error: 'only an owner can promote to owner' });
      }
      await pool.query(
        'UPDATE tenant_members SET role = $1 WHERE tenant_id = $2 AND user_id = $3',
        [role, req.tenantId, userId],
      );
    }
    if (password) {
      if (String(password).length < 8) {
        return res.status(400).json({ error: 'password of 8+ chars required' });
      }
      await pool.query(
        'UPDATE users SET password_hash = $1 WHERE id = $2',
        [bcrypt.hashSync(String(password), 10), userId],
      );
    }
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// DELETE /api/tenants/:tenantId/users/:userId
router.delete('/:userId', requireAuth, requireRole('admin', pool), async (req, res, next) => {
  const { userId } = req.params;
  if (userId === req.user.id) {
    return res.status(400).json({ error: 'cannot remove yourself' });
  }
  try {
    const existing = await pool.query(
      'SELECT role FROM tenant_members WHERE tenant_id = $1 AND user_id = $2',
      [req.tenantId, userId],
    );
    if (!existing.rows[0]) return res.status(404).json({ error: 'user not in tenant' });
    if (existing.rows[0].role === 'owner' && (await countOwners(req.tenantId)) <= 1) {
      return res.status(400).json({ error: 'cannot remove the last owner' });
    }
    await pool.query(
      'DELETE FROM tenant_members WHERE tenant_id = $1 AND user_id = $2',
      [req.tenantId, userId],
    );
    res.status(204).end();
  } catch (e) { next(e); }
});

module.exports = router;
