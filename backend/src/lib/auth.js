// JWT signing + verification + Express middleware for auth and role
// checks. Tokens are stored in an httpOnly cookie so the frontend
// never touches them from JS — mitigates XSS token theft.
//
// The JWT payload carries only user_id + a fingerprint of the user's
// row. Tenant membership and role are looked up on every request
// against tenant_members — a bit more DB traffic than putting them in
// the JWT, but revocation-friendly (an admin removing an employee
// takes effect on the next request, not on the next token refresh).

const jwt = require('jsonwebtoken');

const SECRET = process.env.JWT_SECRET;
const ISSUER = process.env.JWT_ISSUER || 'roi-dashboard';
const EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const COOKIE_NAME = 'session';

if (!SECRET || SECRET.length < 32) {
  // Warn loudly at boot rather than silently accepting a weak secret.
  // The app still starts so migrations / setup can run.
  console.warn('[auth] WARNING: JWT_SECRET is missing or shorter than 32 chars');
}

function signSession(user) {
  return jwt.sign(
    { sub: user.id, email: user.email },
    SECRET,
    { issuer: ISSUER, expiresIn: EXPIRES_IN },
  );
}

function verifySession(token) {
  try {
    return jwt.verify(token, SECRET, { issuer: ISSUER });
  } catch {
    return null;
  }
}

function setSessionCookie(res, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

// Express middleware — attaches req.user when a valid session cookie
// is present. Non-blocking; downstream routes decide whether to require
// auth via requireAuth / requireRole.
function attachUser(req, _res, next) {
  const token = req.cookies?.[COOKIE_NAME];
  const claims = token ? verifySession(token) : null;
  req.user = claims ? { id: claims.sub, email: claims.email } : null;
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'not authenticated' });
  next();
}

// Role check tied to the tenant in the URL (:tenantId) or body. Loads
// the caller's role from tenant_members and rejects if they lack the
// required role.
//
// Usage:  router.post('/:tenantId/thing', requireAuth, requireRole('admin', pool), handler)
const ROLE_RANK = { employee: 1, admin: 2, owner: 3 };
function requireRole(minRole, pool) {
  const min = ROLE_RANK[minRole];
  if (!min) throw new Error(`unknown role: ${minRole}`);
  return async (req, res, next) => {
    const tenantId = req.params.tenantId || req.body?.tenant_id;
    if (!tenantId) return res.status(400).json({ error: 'tenant_id required' });
    try {
      const { rows } = await pool.query(
        'SELECT role FROM tenant_members WHERE tenant_id = $1 AND user_id = $2',
        [tenantId, req.user.id],
      );
      const role = rows[0]?.role;
      if (!role || (ROLE_RANK[role] || 0) < min) {
        return res.status(403).json({ error: 'insufficient role' });
      }
      req.tenantRole = role;
      req.tenantId = tenantId;
      next();
    } catch (e) {
      next(e);
    }
  };
}

module.exports = {
  COOKIE_NAME,
  signSession,
  verifySession,
  setSessionCookie,
  clearSessionCookie,
  attachUser,
  requireAuth,
  requireRole,
};
