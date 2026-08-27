#!/usr/bin/env node
// Migration runner. Applies every .sql file in ../migrations in
// lexical order, skipping ones already recorded in schema_migrations.
// Each file runs in its own transaction — a failure rolls that file
// back and stops the run; no partial state.
//
// Usage:  npm run migrate

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { pool } = require('../src/db/pool');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');

async function tableExists(client, name) {
  const { rows } = await client.query(
    `SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = $1`,
    [name],
  );
  return rows.length > 0;
}

async function alreadyApplied(client) {
  if (!(await tableExists(client, 'schema_migrations'))) return new Set();
  const { rows } = await client.query('SELECT filename FROM schema_migrations');
  return new Set(rows.map((r) => r.filename));
}

async function main() {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  if (files.length === 0) {
    console.log('[migrate] no migration files found');
    return;
  }

  const client = await pool.connect();
  try {
    const applied = await alreadyApplied(client);
    let ran = 0;
    for (const filename of files) {
      if (applied.has(filename)) {
        console.log(`[migrate] skip  ${filename}  (already applied)`);
        continue;
      }
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, filename), 'utf8');
      console.log(`[migrate] apply ${filename}`);
      try {
        await client.query('BEGIN');
        await client.query(sql);
        // schema_migrations only exists after 0001 runs, so guard the
        // insert with a table check.
        if (await tableExists(client, 'schema_migrations')) {
          await client.query(
            'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING',
            [filename],
          );
        }
        await client.query('COMMIT');
        ran += 1;
      } catch (e) {
        await client.query('ROLLBACK');
        console.error(`[migrate] FAIL  ${filename}: ${e.message}`);
        process.exit(1);
      }
    }
    console.log(`[migrate] done — ${ran} applied, ${files.length - ran} skipped`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error('[migrate] fatal:', e);
  process.exit(1);
});
