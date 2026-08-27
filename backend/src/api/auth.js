// /api/auth routes: login, logout, me.
//
// login    POST   { email, password }         → 200 + session cookie
// logout   POST   (session cookie required)   → 204
// me       GET    (session cookie optional)   → { user, tenants }

const express = require('express');
const bcrypt = require('bcryptjs');
const { pool } = require('../db/pool');
const {
  signSession,
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
} = require('../lib/auth');
const MIN_PW = 6;

const router = express.Router();

router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'email and password required' });
    }
    const { rows } = await pool.query(
      'SELECT id, email, password_hash, display_name FROM users WHERE email = $1',
      [String(email).toLowerCase().trim()],
    );
    const user = rows[0];
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      // Same message for both branches so we don't leak account existence.
      return res.status(401).json({ error: 'invalid credentials' });
    }
    await pool.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    setSessionCookie(res, signSession(user));
    res.json({
      user: { id: user.id, email: user.email, display_name: user.display_name },
    });
  } catch (e) {
    next(e);
  }
});

router.post('/logout', (_req, res) => {
  clearSessionCookie(res);
  res.status(204).end();
});

// Returns the current user PLUS the list of tenants they belong to
// with their role in each. The frontend uses this to render the
// tenant switcher and gate UI on role.
router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const [userRes, membershipsRes] = await Promise.all([
      pool.query(
        'SELECT id, email, display_name, last_login_at FROM users WHERE id = $1',
        [req.user.id],
      ),
      pool.query(
        `SELECT t.id, t.name, m.role
           FROM tenant_members m
           JOIN tenants t ON t.id = m.tenant_id
          WHERE m.user_id = $1
          ORDER BY t.name`,
        [req.user.id],
      ),
    ]);
    if (!userRes.rows[0]) {
      // Session valid but user row deleted since — treat as logged out.
      clearSessionCookie(res);
      return res.status(401).json({ error: 'user not found' });
    }
    res.json({
      user: userRes.rows[0],
      tenants: membershipsRes.rows,
    });
  } catch (e) {
    next(e);
  }
});

// Change own password. Requires current password so a stolen session
// cookie (XSS-mitigated but still theoretically possible) can't be
// used to lock the real user out.
router.post('/change-password', requireAuth, async (req, res, next) => {
  const { current_password, new_password } = req.body || {};
  if (!current_password || !new_password) {
    return res.status(400).json({ error: 'current_password and new_password required' });
  }
  if (String(new_password).length < MIN_PW) {
    return res.status(400).json({ error: `new_password must be at least ${MIN_PW} chars` });
  }
  try {
    const { rows } = await pool.query(
      'SELECT id, password_hash FROM users WHERE id = $1',
      [req.user.id],
    );
    const u = rows[0];
    if (!u || !bcrypt.compareSync(current_password, u.password_hash)) {
      return res.status(401).json({ error: 'current password incorrect' });
    }
    await pool.query(
      'UPDATE users SET password_hash = $1 WHERE id = $2',
      [bcrypt.hashSync(new_password, 10), u.id],
    );
    res.json({ ok: true });
  } catch (e) { next(e); }
});

module.exports = router;
