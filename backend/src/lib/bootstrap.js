// One-time bootstrap: when the users table is empty, seed a single
// tenant + an owner using BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD.
// After that, the env vars are inert — user management happens in the
// UI. This is the pattern the previous project used and it works well.

const bcrypt = require('bcryptjs');

async function bootstrapIfEmpty(pool) {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM users');
  if (rows[0].n > 0) return { seeded: false };

  const email = (process.env.BOOTSTRAP_ADMIN_EMAIL || 'admin@example.com')
    .toLowerCase()
    .trim();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || 'admin1234';
  const displayName = 'Owner';
  const tenantName = 'Default';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const t = await client.query(
      'INSERT INTO tenants (name) VALUES ($1) RETURNING id',
      [tenantName],
    );
    const u = await client.query(
      `INSERT INTO users (email, password_hash, display_name)
       VALUES ($1, $2, $3) RETURNING id`,
      [email, bcrypt.hashSync(password, 10), displayName],
    );
    await client.query(
      `INSERT INTO tenant_members (tenant_id, user_id, role)
       VALUES ($1, $2, 'owner')`,
      [t.rows[0].id, u.rows[0].id],
    );
    await client.query('COMMIT');
    console.log(`[bootstrap] seeded owner "${email}" on tenant "${tenantName}"`);
    return { seeded: true, email, tenantId: t.rows[0].id };
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { bootstrapIfEmpty };
