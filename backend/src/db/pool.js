// Single Postgres pool shared by every module. Reads from DATABASE_URL
// when set, otherwise from the discrete PG* env vars — both patterns
// are common (PaaS providers hand out a URL; a self-hosted Postgres
// with peer/socket auth uses discrete vars).

const { Pool } = require('pg');

function buildPool() {
  if (process.env.DATABASE_URL) {
    return new Pool({ connectionString: process.env.DATABASE_URL });
  }
  return new Pool({
    host: process.env.PGHOST || '/var/run/postgresql',
    port: Number(process.env.PGPORT) || 5432,
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    database: process.env.PGDATABASE,
    max: 20,
    idleTimeoutMillis: 30_000,
  });
}

const pool = buildPool();

// Surface pool-level errors instead of crashing the process — a single
// broken client should not take the whole server down.
pool.on('error', (err) => {
  console.error('[db] pool error:', err.message);
});

module.exports = { pool };
