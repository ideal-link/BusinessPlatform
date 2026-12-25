import assert from 'node:assert/strict';
import { SqlDriver } from '@objectstack/driver-sql';

// Each SDK handle owns a cached organization and a serialized write queue.
// The same physical session owns the tenant lock AND executes all statements.
// Never let Knex replace a lost session underneath stale cached permissions.
export function postgresDriver({ postgresUrl, tenant }) {
  assert.ok(
    typeof postgresUrl === 'string' && /^postgres(ql)?:\/\//.test(postgresUrl),
    'INVALID_POSTGRES_URL',
  );
  assert.ok(typeof tenant === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(tenant), 'INVALID_TENANT');
  assert.ok(URL.canParse(postgresUrl), 'INVALID_POSTGRES_URL');
  const url = new URL(postgresUrl);
  assert.ok(url.hostname && url.pathname.length > 1, 'INVALID_POSTGRES_URL');
  const schema = 'bp_' + tenant;
  let initialized = false;
  async function prepare(connection) {
    assert.ok(!initialized, 'POSTGRES_SESSION_LOST');
    const lock = await connection.query(
      'SELECT pg_try_advisory_lock(180365,hashtext($1)) AS acquired',
      [schema],
    );
    assert.ok(lock.rows[0].acquired, 'ALREADY_OPEN');
    const present = await connection.query('SELECT 1 FROM pg_namespace WHERE nspname=$1', [schema]);
    if (!present.rowCount) await connection.query('CREATE SCHEMA "' + schema + '"');
    await connection.query('SET search_path TO "' + schema + '"');
    await connection.query("SET TIME ZONE 'UTC'");
    const info = await connection.query('SELECT current_schema() AS name');
    assert.equal(info.rows[0].name, schema, 'INVALID_POSTGRES_SCHEMA');
    initialized = true;
  }
  return new SqlDriver({
    client: 'pg',
    connection: { connectionString: postgresUrl, connectionTimeoutMillis: 10000 },
    searchPath: [schema],
    acquireConnectionTimeout: 12000,
    pool: {
      min: 1,
      max: 1,
      afterCreate(connection, done) {
        prepare(connection).then(
          () => done(null, connection),
          async (e) => {
            await connection.end().catch(() => {});
            done(e, connection);
          },
        );
      },
    },
  });
}
