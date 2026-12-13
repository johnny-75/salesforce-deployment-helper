import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.factory.js';
import { DEV_USER_HEADER } from '../auth/authenticator.js';
import { csvCell } from './audit-log.service.js';

describe('csvCell', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
  });

  it('defuses spreadsheet formulas', () => {
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
  });

  it('writes objects as JSON and nothing for null', () => {
    expect(csvCell({ role: 'admin' })).toBe('"{""role"":""admin""}"');
    expect(csvCell(null)).toBe('');
  });
});

const appUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.MIGRATE_DATABASE_URL;
if (process.env.CI && (!appUrl || !ownerUrl)) {
  throw new Error('CI must run the database tests: set DATABASE_URL and MIGRATE_DATABASE_URL.');
}

interface Res {
  status: number;
  body: Record<string, unknown>;
  text: string;
  headers: Record<string, unknown>;
}

// Needs a migrated database and the app role (pnpm db:setup). CI provides both.
describe.skipIf(!appUrl || !ownerUrl)('audit log API', () => {
  const run = randomUUID().slice(0, 8);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const ids = {
    admin: randomUUID(),
    viewer: randomUUID(),
    target: randomUUID(),
    bAdmin: randomUUID(),
  };
  const emails = {
    admin: `admin@audit-a-${run}.test`,
    viewer: `viewer@audit-a-${run}.test`,
    target: `target@audit-a-${run}.test`,
    bAdmin: `admin@audit-b-${run}.test`,
  };
  let owner: pg.Client;
  let app: NestFastifyApplication;

  async function call(
    as: string,
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    payload?: object,
  ): Promise<Res> {
    const res = await app.inject({
      method,
      url,
      headers: { [DEV_USER_HEADER]: as, 'user-agent': 'audit-test/1.0' },
      ...(payload && { payload }),
    });
    let body: Record<string, unknown>;
    try {
      body = res.json();
    } catch {
      body = {};
    }
    return { status: res.statusCode, body, text: res.body, headers: res.headers };
  }

  type Event = {
    id: string;
    action: string;
    actor: { id: string | null; email: string | null };
    target: { id: string; label: string } | null;
    before: unknown;
    after: unknown;
    metadata: Record<string, unknown> | null;
    requestId: string | null;
    userAgent: string | null;
  };
  const eventsOf = (res: Res) => res.body.events as Event[];

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    await owner.query(
      `INSERT INTO tenants (id, slug, name, updated_at) VALUES ($1, $2, $2, now()), ($3, $4, $4, now())`,
      [tenantA, `audit-a-${run}`, tenantB, `audit-b-${run}`],
    );
    const users: [string, string, string, string][] = [
      [ids.admin, tenantA, emails.admin, 'admin'],
      [ids.viewer, tenantA, emails.viewer, 'viewer'],
      [ids.target, tenantA, emails.target, 'developer'],
      [ids.bAdmin, tenantB, emails.bAdmin, 'admin'],
    ];
    for (const [id, tenant, email, role] of users) {
      await owner.query(
        `INSERT INTO users (id, tenant_id, email, role, status, updated_at)
         VALUES ($1, $2, $3, $4, 'active', now())`,
        [id, tenant, email, role],
      );
    }
    app = await createApp();
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
    const tenants = [tenantA, tenantB];
    await owner?.query('DELETE FROM sessions WHERE tenant_id = ANY($1::uuid[])', [tenants]);
    await owner?.query('DELETE FROM users WHERE tenant_id = ANY($1::uuid[])', [tenants]);
    await owner?.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [tenants]);
    await owner?.end();
  });

  it('records a role change with before/after and the request it came from', async () => {
    const res = await call(ids.admin, 'PATCH', `/v1/users/${ids.target}`, { role: 'viewer' });
    expect(res.status).toBe(200);
    const requestId = res.headers['x-request-id'];
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);

    const list = await call(ids.viewer, 'GET', '/v1/audit-events?action=user.role.changed');
    expect(list.status).toBe(200);
    expect(eventsOf(list)).toEqual([
      expect.objectContaining({
        action: 'user.role.changed',
        actionLabel: 'Changed a user’s role',
        actor: { type: 'user', id: ids.admin, email: emails.admin },
        target: { type: 'user', id: ids.target, label: emails.target },
        before: { role: 'developer' },
        after: { role: 'viewer' },
        requestId,
        userAgent: 'audit-test/1.0',
        ip: '127.0.0.1',
      }),
    ]);
  });

  it('records invitations, without the invitation token', async () => {
    const res = await call(ids.admin, 'POST', '/v1/users/invitations', {
      email: `new@audit-a-${run}.test`,
      role: 'developer',
    });
    expect(res.status).toBe(201);
    const token = String(res.body.inviteUrl).split('/invite/')[1] ?? '';
    const list = await call(ids.admin, 'GET', '/v1/audit-events?action=user.invited');
    expect(eventsOf(list)[0]).toMatchObject({
      target: { label: `new@audit-a-${run}.test` },
      after: { role: 'developer', status: 'invited' },
      metadata: { reinvite: false },
    });
    expect(JSON.stringify(list.body)).not.toContain(token);
  });

  it('pages newest first with a cursor', async () => {
    for (const role of ['developer', 'release_manager', 'viewer'] as const) {
      await call(ids.admin, 'PATCH', `/v1/users/${ids.target}`, { role });
    }
    const first = await call(ids.admin, 'GET', '/v1/audit-events?action=user.role.changed&limit=2');
    expect(eventsOf(first)).toHaveLength(2);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await call(
      ids.admin,
      'GET',
      `/v1/audit-events?action=user.role.changed&limit=2&cursor=${String(first.body.nextCursor)}`,
    );
    expect(eventsOf(second)).toHaveLength(2);
    expect(second.body.nextCursor).toBeNull();
    const all = [...eventsOf(first), ...eventsOf(second)];
    expect(new Set(all.map((e) => e.id)).size).toBe(4);
    // Newest first: the last change (to viewer) leads.
    expect(all[0]?.after).toEqual({ role: 'viewer' });
    expect(all[3]?.after).toEqual({ role: 'viewer' });
    expect(all[3]?.before).toEqual({ role: 'developer' });
  });

  it('filters by actor, target and time', async () => {
    const byTarget = await call(ids.admin, 'GET', `/v1/audit-events?targetId=${ids.target}`);
    expect(eventsOf(byTarget).every((e) => e.target?.id === ids.target)).toBe(true);
    const byEmail = await call(ids.admin, 'GET', `/v1/audit-events?actorEmail=ADMIN@AUDIT-A`);
    expect(eventsOf(byEmail).length).toBeGreaterThan(0);
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const none = await call(ids.admin, 'GET', `/v1/audit-events?from=${future}`);
    expect(eventsOf(none)).toEqual([]);
  });

  it('shows each workspace only its own events', async () => {
    const b = await call(ids.bAdmin, 'GET', '/v1/audit-events');
    expect(b.status).toBe(200);
    expect(eventsOf(b)).toEqual([]);
  });

  it('rejects unknown actions and bad cursors with a cause and a fix', async () => {
    const bad = await call(ids.admin, 'GET', '/v1/audit-events?action=user.deleted');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({
      cause: expect.stringContaining('unknown action'),
      fix: expect.any(String),
    });
    const cursor = await call(ids.admin, 'GET', '/v1/audit-events?cursor=nonsense');
    expect(cursor.status).toBe(400);
  });

  it('lists the action catalogue', async () => {
    const res = await call(ids.viewer, 'GET', '/v1/audit-events/actions');
    expect(res.body.actions).toEqual(
      expect.arrayContaining([{ action: 'auth.login.succeeded', label: 'Signed in' }]),
    );
  });

  it('exports CSV oldest first and records the export', async () => {
    const res = await call(
      ids.viewer,
      'GET',
      '/v1/audit-events/export?format=csv&action=user.role.changed',
    );
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="audit-log-.*\.csv"$/,
    );
    expect(res.headers['x-audit-event-count']).toBe('4');
    const lines = res.text
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines[0]).toBe(
      'occurredAt,action,actionLabel,actorType,actorId,actorEmail,targetType,targetId,targetLabel,before,after,metadata,ip,userAgent,requestId,id',
    );
    expect(lines).toHaveLength(5);
    expect(lines[1]).toContain('"{""role"":""developer""}"');

    const exported = await call(ids.admin, 'GET', '/v1/audit-events?action=audit_log.exported');
    expect(eventsOf(exported)[0]).toMatchObject({
      actor: { id: ids.viewer },
      metadata: {
        format: 'csv',
        eventCount: 4,
        filters: { action: ['user.role.changed'] },
      },
    });
  });

  it('exports JSON', async () => {
    const res = await call(
      ids.admin,
      'GET',
      '/v1/audit-events/export?format=json&action=user.role.changed',
    );
    expect(res.status).toBe(200);
    const events = JSON.parse(res.text) as Event[];
    expect(events.map((e) => e.action)).toEqual(Array(4).fill('user.role.changed'));
    expect(events[0]?.before).toEqual({ role: 'developer' });
  });

  it('exports an empty file when nothing matches', async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const res = await call(ids.admin, 'GET', `/v1/audit-events/export?format=json&from=${future}`);
    expect(JSON.parse(res.text)).toEqual([]);
  });
});
