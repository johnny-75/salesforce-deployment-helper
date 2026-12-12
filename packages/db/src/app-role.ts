import pg from 'pg';

/**
 * Create or update the login role the app connects as (the user in DATABASE_URL) and make it a
 * member of `sfdh_app`, the group the migrations grant table access to. Runs as the schema owner.
 * The role is never a superuser and never bypasses RLS, so tenant isolation always applies to it.
 */
export async function ensureAppRole(ownerUrl: string, appUrl: string): Promise<string> {
  const app = new URL(appUrl);
  const owner = new URL(ownerUrl);
  const roleName = decodeURIComponent(app.username);
  const password = decodeURIComponent(app.password);
  if (!roleName || !password) {
    throw new Error('DATABASE_URL must include the app role name and password.');
  }
  if (roleName === decodeURIComponent(owner.username)) {
    throw new Error(
      'DATABASE_URL uses the schema owner, which bypasses row-level security. Use a separate app role.',
    );
  }

  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const role = client.escapeIdentifier(roleName);
    const secret = client.escapeLiteral(password);
    const attrs = 'LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE INHERIT';
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [roleName]);
    await client.query(
      exists.rowCount
        ? `ALTER ROLE ${role} WITH ${attrs} PASSWORD ${secret}`
        : `CREATE ROLE ${role} WITH ${attrs} PASSWORD ${secret}`,
    );
    await client.query(`GRANT sfdh_app TO ${role}`);
    return roleName;
  } finally {
    await client.end();
  }
}
