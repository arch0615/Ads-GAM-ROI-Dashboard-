require('dotenv').config();

const express = require('express');
const cookieParser = require('cookie-parser');
const { pool } = require('./src/db/pool');
const { attachUser } = require('./src/lib/auth');
const { bootstrapIfEmpty } = require('./src/lib/bootstrap');
const authRoutes = require('./src/api/auth');
const usersRoutes = require('./src/api/users');
const googleAccountsRoutes = require('./src/api/google-accounts');
const gamAccountsRoutes = require('./src/api/gam-accounts');
const calendarRoutes = require('./src/api/calendar');
const campaignsRoutes = require('./src/api/campaigns');
const placementsRoutes = require('./src/api/placements');
const rulesRoutes = require('./src/api/rules');
const syncStateRoutes = require('./src/api/sync-state');
const scheduler = require('./src/sync/scheduler');

const app = express();

// /health is pinned BEFORE any middleware or router. Bare handler with
// a fixed 2-byte body so upstream health probes always succeed in µs,
// even when the DB is hot or the API is doing heavy work. Learned this
// the hard way on the last project — a busy Express chain adds enough
// latency to trip nginx into marking the upstream dead.
app.get('/health', (_req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' });
  res.end('ok');
});

// Slightly richer health check that also confirms the DB is reachable.
// Guarded on a query timeout so a stalled DB does not hang the probe.
app.get('/health/db', async (_req, res) => {
  try {
    const { rows } = await pool.query('SELECT 1 AS ok');
    res.json({ ok: rows[0]?.ok === 1 });
  } catch (e) {
    res.status(503).json({ ok: false, error: e.message });
  }
});

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(attachUser);

app.use('/api/auth', authRoutes);
app.use('/api/tenants/:tenantId/users', usersRoutes);
app.use('/api/tenants/:tenantId/google-accounts', googleAccountsRoutes);
app.use('/api/tenants/:tenantId/gam-accounts', gamAccountsRoutes);
app.use('/api/tenants/:tenantId/calendar', calendarRoutes);
app.use('/api/tenants/:tenantId/campaigns', campaignsRoutes);
app.use('/api/tenants/:tenantId/placements', placementsRoutes);
app.use('/api/tenants/:tenantId/rules', rulesRoutes);
app.use('/api/tenants/:tenantId/sync-state', syncStateRoutes);
// The OAuth callback is public (browser arrives from accounts.google.com).
app.get('/api/oauth/google-ads/callback', googleAccountsRoutes.oauthCallback);

// Central error handler. Every route funnels through here on throw or
// next(err). Log server-side, hand the client a minimal message —
// never leak stack traces.
app.use((err, _req, res, _next) => {
  console.error('[api] unhandled error:', err);
  const status = err.status && Number.isInteger(err.status) ? err.status : 500;
  res.status(status).json({ error: err.publicMessage || 'internal error' });
});

const PORT = Number(process.env.PORT) || 4000;
const server = app.listen(PORT, async () => {
  console.log(`[api] listening on :${PORT}  env=${process.env.NODE_ENV || 'development'}`);
  // Seed the first owner on a fresh DB. Safe to call every boot —
  // bails out immediately when users.count > 0.
  try {
    await bootstrapIfEmpty(pool);
  } catch (e) {
    console.error('[bootstrap] failed:', e.message);
  }
  scheduler.start();
});

// Graceful shutdown so PM2 restarts don't cut off in-flight requests.
function shutdown(signal) {
  console.log(`[api] ${signal} received — draining`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
