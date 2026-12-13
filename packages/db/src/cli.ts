#!/usr/bin/env node
/**
 * Database operations, runnable from the api image in staging and production:
 *   sfdh-db migrate          apply pending migrations (as the schema owner)
 *   sfdh-db ensure-app-role  create/update the app's login role from DATABASE_URL
 *   sfdh-db seed             load demo tenants and users (local and staging only); demo users
 *                            get SEED_USER_PASSWORD as their password when it is set
 *   sfdh-db setup            all three of the above, in order (seed only with --seed)
 *   sfdh-db reset-password <workspace> <email> [--reset-mfa]
 *                            print a one-time password reset link for a user (runbook: the
 *                            only admin of a workspace forgot their password); --reset-mfa also
 *                            clears their authenticator app (lost phone)
 *   sfdh-db create-operator <email> [--name "Full Name"] [--reset]
 *                            create a platform operator for the operator console and print a
 *                            one-time setup link (24 hours). Run again to print a new link until
 *                            it is used; --reset clears an existing operator's password and
 *                            authenticator (lost phone) and signs them out everywhere
 *   sfdh-db disable-operator <email>
 *                            stop an operator signing in and end their sessions
 *   sfdh-db grandfather-sso-domains --staging
 *                            mark every pending SSO email domain verified without a DNS check.
 *                            Staging only, once, right after the domain verification migration
 *                            (production starts clean: its domains must be verified in DNS)
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureAppRole } from './app-role.js';
import { recordAuditEvent, SYSTEM_ACTOR } from './audit.js';
import { Database } from './index.js';
import { operatorSetupPath } from './operators.js';
import { createOperator, disableOperator } from './operator-cli.js';
import { issuePasswordReset, passwordResetPath } from './password-reset.js';
import { seed } from './seed.js';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set. Add it to .env (see .env.example).`);
  }
  return value;
}

function migrate(): void {
  requireEnv('MIGRATE_DATABASE_URL');
  const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  const result = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: packageRoot,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    throw new Error('Migration failed; see the Prisma output above.');
  }
}

async function appRole(): Promise<void> {
  const role = await ensureAppRole(requireEnv('MIGRATE_DATABASE_URL'), requireEnv('DATABASE_URL'));
  console.log(`App role "${role}" is ready.`);
}

async function runSeed(): Promise<void> {
  const password = process.env.SEED_USER_PASSWORD;
  if (password !== undefined && password.length < 12) {
    throw new Error('SEED_USER_PASSWORD must be at least 12 characters.');
  }
  await seed(requireEnv('MIGRATE_DATABASE_URL'), password || undefined);
  console.log(
    password
      ? 'Seed data loaded. Demo users without a password now have SEED_USER_PASSWORD.'
      : 'Seed data loaded. Set SEED_USER_PASSWORD to give demo users a password for email sign-in.',
  );
}

/**
 * Same rules and audit event as the admin endpoint, but run by an operator with database access,
 * so a workspace whose only admin is locked out can recover. The audit event's actor is the
 * system, with `via: runbook`.
 */
async function resetPassword(args: string[]) {
  const resetMfa = args.includes('--reset-mfa');
  const [workspace, email] = args.filter((a) => !a.startsWith('--'));
  if (!workspace || !email) {
    throw new Error('Usage: sfdh-db reset-password <workspace> <email> [--reset-mfa]');
  }
  const appUrl = requireEnv('APP_URL').replace(/\/+$/, '');
  const db = new Database({ url: requireEnv('DATABASE_URL') });
  try {
    const tenantId = await db.findTenantIdBySlug(workspace.trim().toLowerCase());
    if (!tenantId) throw new Error(`No workspace "${workspace}". Check the workspace slug.`);
    const issued = await db.withTenant(tenantId, (tx) =>
      issuePasswordReset(tx, {
        tenantId,
        where: { email: email.trim().toLowerCase() },
        actor: SYSTEM_ACTOR,
        via: 'runbook',
        resetMfa,
      }),
    );
    if (!issued.ok) {
      const why = {
        not_found: `No user ${email} in workspace "${workspace}".`,
        not_active: `${email} is ${issued.user?.status ?? 'not active'}; only active users can reset a password.`,
        sso_required: `"${workspace}" enforces SSO and ${email} is not an admin; they sign in through the identity provider.`,
      }[issued.reason];
      throw new Error(why);
    }
    console.log(
      `Password reset link for ${issued.user.email} (valid until ${issued.expiresAt.toISOString()}):`,
    );
    console.log(`${appUrl}${passwordResetPath(issued.token)}`);
    console.log(
      issued.user.mfaEnabledAt
        ? 'They also need a code from their authenticator app (lost phone: run again with --reset-mfa).'
        : 'No authenticator code is needed; they set up an authenticator app at their next sign-in.',
    );
    console.log('Share the link with them only, over a trusted channel.');
  } finally {
    await db.close();
  }
}

/**
 * Before domain verification, the first workspace to add a domain owned it. On staging those
 * domains are kept working by marking them verified; each gets an audit event saying so.
 */
async function grandfatherSsoDomains(args: string[]): Promise<void> {
  if (!args.includes('--staging')) {
    throw new Error(
      'Staging only: this skips the DNS ownership check. Run with --staging to confirm. Never run it in production.',
    );
  }
  const db = new Database({ url: requireEnv('DATABASE_URL') });
  try {
    let count = 0;
    for (const claim of await db.listSsoDomainsForJobs()) {
      if (claim.status !== 'pending') continue;
      const done = await db.withTenant(claim.tenantId, async (tx) => {
        const { count: updated } = await tx.ssoDomain.updateMany({
          where: { id: claim.id, status: 'pending' },
          data: { status: 'verified', verifiedAt: new Date() },
        });
        if (updated > 0) {
          await recordAuditEvent(tx, {
            tenantId: claim.tenantId,
            action: 'sso_domain.verified',
            actor: SYSTEM_ACTOR,
            target: { type: 'sso_domain', id: claim.id, label: claim.domain },
            metadata: { via: 'runbook', reason: 'grandfathered' },
          });
        }
        return updated > 0;
      });
      if (done) {
        count += 1;
        console.log(`Verified ${claim.domain} (tenant ${claim.tenantId}).`);
      }
    }
    console.log(`Grandfathered ${count} domain(s).`);
  } finally {
    await db.close();
  }
}

/**
 * Operators are created here and nowhere else: the app role cannot insert into `operators`, so
 * this runs as the schema owner. The link is the only way to choose the first password.
 */
async function runCreateOperator(args: string[]): Promise<void> {
  const nameAt = args.indexOf('--name');
  const name = nameAt >= 0 ? args[nameAt + 1] : undefined;
  const positional = args.filter((a, i) => !a.startsWith('--') && (nameAt < 0 || i !== nameAt + 1));
  const [email] = positional;
  if (!email) {
    throw new Error('Usage: sfdh-db create-operator <email> [--name "Full Name"] [--reset]');
  }
  const appUrl = requireEnv('APP_URL').replace(/\/+$/, '');
  const created = await createOperator(requireEnv('MIGRATE_DATABASE_URL'), {
    email,
    ...(name !== undefined && { name }),
    reset: args.includes('--reset'),
  });
  const verb = { created: 'Created', link_replaced: 'New setup link for', reset: 'Reset' }[
    created.outcome
  ];
  console.log(
    `${verb} operator ${created.email} (valid until ${created.expiresAt.toISOString()}):`,
  );
  console.log(`${appUrl}${operatorSetupPath(created.token)}`);
  console.log(
    'They open the link, choose a password and set up an authenticator app. Share it with them only, over a trusted channel.',
  );
}

async function runDisableOperator(args: string[]): Promise<void> {
  const [email] = args.filter((a) => !a.startsWith('--'));
  if (!email) throw new Error('Usage: sfdh-db disable-operator <email>');
  const { revokedSessions } = await disableOperator(requireEnv('MIGRATE_DATABASE_URL'), email);
  console.log(
    `Disabled operator ${email.trim().toLowerCase()}; ended ${revokedSessions} session(s).`,
  );
}

async function main(): Promise<void> {
  const [command, ...flags] = process.argv.slice(2);
  switch (command) {
    case 'migrate':
      return migrate();
    case 'ensure-app-role':
      return appRole();
    case 'seed':
      return runSeed();
    case 'reset-password':
      return resetPassword(flags);
    case 'grandfather-sso-domains':
      return grandfatherSsoDomains(flags);
    case 'create-operator':
      return runCreateOperator(flags);
    case 'disable-operator':
      return runDisableOperator(flags);
    case 'setup':
      migrate();
      await appRole();
      if (flags.includes('--seed')) await runSeed();
      return;
    default:
      console.error(
        'Usage: sfdh-db <migrate|ensure-app-role|seed|setup [--seed]|reset-password <workspace> <email> [--reset-mfa]|create-operator <email> [--name "Full Name"] [--reset]|disable-operator <email>|grandfather-sso-domains --staging>',
      );
      process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
