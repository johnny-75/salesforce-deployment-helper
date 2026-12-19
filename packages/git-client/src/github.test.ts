import { createPublicKey, createVerify, generateKeyPairSync } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { GitHubAppProvider } from './github.js';
import { GitProviderError } from './provider.js';

// GitHub hands out PKCS#1 keys ("BEGIN RSA PRIVATE KEY"); test with the same format.
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const APP_ID = '123456';
const INSTALLATION = '987654';
const API = 'https://api.github.test';
const HEAD = 'a'.repeat(8) + 'b'.repeat(32);
const BIG = 'c'.repeat(40);

interface Call {
  method: string;
  path: string;
  authorization: string;
}

function verifyJwt(token: string): Record<string, unknown> {
  const [header, payload, signature] = token.split('.');
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${header}.${payload}`);
  if (!verifier.verify(createPublicKey(publicKey), Buffer.from(signature ?? '', 'base64url'))) {
    throw new Error('bad JWT signature');
  }
  return JSON.parse(Buffer.from(payload ?? '', 'base64url').toString()) as Record<string, unknown>;
}

/** A fake GitHub REST API: app JWT for /app/*, installation token for /installation/*. */
function fakeGitHub(repoCount: number) {
  const calls: Call[] = [];
  let installation: Record<string, unknown> | null = {
    id: Number(INSTALLATION),
    account: { login: 'acme', type: 'Organization' },
    repository_selection: 'selected',
    permissions: { contents: 'read', metadata: 'read', checks: 'write', statuses: 'write' },
    suspended_at: null,
  };
  let failWith: number | null = null;
  const token = `ghs_${'x'.repeat(36)}`;
  const repos = Array.from({ length: repoCount }, (_, i) => ({
    id: 1000 + i,
    full_name: `acme/repo-${i}`,
    default_branch: i === 0 ? 'develop' : 'main',
    private: i % 2 === 0,
  }));

  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : (input as Request).url);
    const headers = new Headers(init?.headers);
    const authorization = headers.get('authorization') ?? '';
    const method = init?.method ?? 'GET';
    calls.push({ method, path: url.pathname, authorization });
    const json = (status: number, body: unknown, extra: Record<string, string> = {}) => {
      const res = new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', ...extra },
      });
      // A real fetch response knows its URL; Octokit's paginator reads it.
      Object.defineProperty(res, 'url', { value: url.toString() });
      return res;
    };
    if (failWith)
      return json(failWith, { message: failWith === 403 ? 'API rate limit exceeded' : 'boom' });

    if (url.pathname.startsWith('/app/')) {
      const claims = verifyJwt(authorization.replace(/^bearer /i, ''));
      if (String(claims.iss) !== APP_ID) return json(401, { message: 'Bad credentials' });
    }
    if (method === 'GET' && url.pathname === `/app/installations/${INSTALLATION}`) {
      return installation ? json(200, installation) : json(404, { message: 'Not Found' });
    }
    if (method === 'POST' && url.pathname === `/app/installations/${INSTALLATION}/access_tokens`) {
      return json(201, {
        token,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        permissions: { contents: 'read', metadata: 'read' },
        repository_selection: 'selected',
      });
    }
    if (method === 'GET' && url.pathname === '/installation/repositories') {
      if (authorization !== `token ${token}`) return json(401, { message: 'Bad credentials' });
      const page = Number(url.searchParams.get('page') ?? '1');
      const perPage = Number(url.searchParams.get('per_page') ?? '30');
      const slice = repos.slice((page - 1) * perPage, page * perPage);
      const last = Math.ceil(repos.length / perPage);
      const link =
        page < last
          ? {
              link: `<${API}/installation/repositories?per_page=${perPage}&page=${page + 1}>; rel="next"`,
            }
          : {};
      return json(200, { total_count: repos.length, repositories: slice }, link);
    }
    if (method === 'GET' && url.pathname.startsWith('/repos/acme/sfdx/')) {
      if (authorization !== `token ${token}`) return json(401, { message: 'Bad credentials' });
      const rest = url.pathname.slice('/repos/acme/sfdx/'.length);
      const accept = headers.get('accept') ?? '';
      const text = (body: string) => new Response(body, { status: 200 });
      if (rest === 'branches/release%2F1.0') return json(200, { commit: { sha: HEAD } });
      if (rest.startsWith('commits/')) {
        const ref = rest.slice('commits/'.length);
        if (!accept.includes('sha')) return json(415, { message: 'want sha' });
        return HEAD.startsWith(ref) ? text(HEAD) : json(422, { message: 'No commit found' });
      }
      if (rest === `git/trees/${HEAD}` && url.searchParams.get('recursive') === 'true') {
        return json(200, {
          truncated: false,
          tree: [
            { path: 'force-app', type: 'tree', sha: 't1' },
            { path: 'force-app/A.cls', type: 'blob', sha: 'b1' },
            { path: 'vendor/lib', type: 'commit', sha: 'c1' },
          ],
        });
      }
      if (rest === `git/trees/${BIG}`) return json(200, { truncated: true, tree: [] });
      if (rest === 'contents/sfdx-project.json' && url.searchParams.get('ref') === HEAD) {
        if (!accept.includes('raw')) return json(415, { message: 'want raw' });
        return text('{"packageDirectories":[]}');
      }
      if (rest === 'contents/secret.txt')
        return json(403, { message: 'Resource not accessible by integration' });
    }
    return json(404, { message: 'Not Found' });
  };

  return {
    fetchFn,
    calls,
    token,
    setInstallation: (value: Record<string, unknown> | null) => {
      installation = value;
    },
    setFailure: (status: number | null) => {
      failWith = status;
    },
  };
}

describe('GitHubAppProvider', () => {
  let gh: ReturnType<typeof fakeGitHub>;
  let provider: GitHubAppProvider;

  beforeEach(() => {
    gh = fakeGitHub(150);
    provider = new GitHubAppProvider(
      { appId: APP_ID, privateKey, apiUrl: API },
      { fetch: gh.fetchFn },
    );
  });

  it('reads the installation as the app, signed with an RS256 JWT', async () => {
    const info = await provider.getInstallation(INSTALLATION);
    expect(info).toEqual({
      id: INSTALLATION,
      accountLogin: 'acme',
      accountType: 'Organization',
      repositorySelection: 'selected',
      permissions: { contents: 'read', metadata: 'read', checks: 'write', statuses: 'write' },
      suspended: false,
    });
    expect(gh.calls).toHaveLength(1);
    expect(gh.calls[0]?.authorization).toMatch(/^bearer eyJ/i);
  });

  it('accepts a private key pasted on one line with literal \\n', async () => {
    const oneLine = new GitHubAppProvider(
      { appId: APP_ID, privateKey: privateKey.replace(/\n/g, '\\n'), apiUrl: API },
      { fetch: gh.fetchFn },
    );
    await expect(oneLine.getInstallation(INSTALLATION)).resolves.toMatchObject({
      id: INSTALLATION,
    });
  });

  it('returns null for an installation GitHub no longer knows', async () => {
    gh.setInstallation(null);
    await expect(provider.getInstallation(INSTALLATION)).resolves.toBeNull();
  });

  it('reports a suspended installation', async () => {
    gh.setInstallation({
      id: Number(INSTALLATION),
      account: { login: 'jane', type: 'User' },
      repository_selection: 'all',
      permissions: {},
      suspended_at: '2026-12-01T00:00:00Z',
    });
    await expect(provider.getInstallation(INSTALLATION)).resolves.toMatchObject({
      accountType: 'User',
      repositorySelection: 'all',
      suspended: true,
    });
  });

  it('lists every repository across pages with a freshly minted installation token', async () => {
    const repos = await provider.listRepositories(INSTALLATION);
    expect(repos).toHaveLength(150);
    expect(repos[0]).toEqual({
      id: '1000',
      fullName: 'acme/repo-0',
      defaultBranch: 'develop',
      private: true,
    });
    const paths = gh.calls.map((c) => `${c.method} ${c.path}`);
    expect(paths).toEqual([
      `POST /app/installations/${INSTALLATION}/access_tokens`,
      'GET /installation/repositories',
      'GET /installation/repositories',
    ]);
  });

  it('mints a new token for every listing: nothing is kept between calls', async () => {
    await provider.listRepositories(INSTALLATION);
    await provider.listRepositories(INSTALLATION);
    expect(gh.calls.filter((c) => c.path.endsWith('/access_tokens'))).toHaveLength(2);
  });

  it('describes failures with a cause and next step, and never the token', async () => {
    gh.setFailure(503);
    const unreachable = await provider.listRepositories(INSTALLATION).catch((e: unknown) => e);
    expect(unreachable).toBeInstanceOf(GitProviderError);
    expect(unreachable).toMatchObject({ code: 'github_unreachable', retryable: true });

    gh.setFailure(403);
    const limited = await provider.getInstallation(INSTALLATION).catch((e: unknown) => e);
    expect(limited).toMatchObject({ code: 'github_rate_limited', retryable: true });
    expect(String((limited as Error).message)).not.toContain(gh.token);
  });

  it('reports credentials GitHub does not accept', async () => {
    const wrongApp = new GitHubAppProvider(
      { appId: '1', privateKey, apiUrl: API },
      { fetch: gh.fetchFn },
    );
    await expect(wrongApp.getInstallation(INSTALLATION)).rejects.toMatchObject({
      code: 'github_app_credentials_invalid',
      retryable: false,
    });
  });

  it('refuses a malformed installation ID before calling GitHub', async () => {
    await expect(provider.listRepositories('12; DROP')).rejects.toThrow();
    expect(gh.calls).toHaveLength(0);
  });

  describe('reading a repository', () => {
    it('shares one installation token across every call of a reader', async () => {
      const repo = provider.openRepository(INSTALLATION, 'acme/sfdx');
      await expect(repo.branchHead('release/1.0')).resolves.toBe(HEAD);
      await expect(repo.resolveCommit(HEAD.slice(0, 7))).resolves.toBe(HEAD);
      await expect(repo.listFiles(HEAD)).resolves.toEqual([{ path: 'force-app/A.cls', sha: 'b1' }]);
      await expect(repo.readFile(HEAD, 'sfdx-project.json')).resolves.toBe(
        '{"packageDirectories":[]}',
      );
      expect(gh.calls.filter((c) => c.path.endsWith('/access_tokens'))).toHaveLength(1);
    });

    it('answers null for a missing branch, commit or file', async () => {
      const repo = provider.openRepository(INSTALLATION, 'acme/sfdx');
      await expect(repo.branchHead('release/nope')).resolves.toBeNull();
      await expect(repo.resolveCommit('1234567')).resolves.toBeNull();
      await expect(repo.resolveCommit('not hex')).resolves.toBeNull();
      await expect(repo.readFile(HEAD, '.forceignore')).resolves.toBeNull();
    });

    it('explains a commit GitHub cannot list in full or does not have', async () => {
      const repo = provider.openRepository(INSTALLATION, 'acme/sfdx');
      await expect(repo.listFiles(BIG)).rejects.toMatchObject({
        code: 'repository_too_large',
        retryable: false,
      });
      await expect(repo.listFiles('d'.repeat(40))).rejects.toMatchObject({
        code: 'commit_not_found',
      });
    });

    it('explains a repository the app may not read', async () => {
      const repo = provider.openRepository(INSTALLATION, 'acme/sfdx');
      await expect(repo.readFile(HEAD, 'secret.txt')).rejects.toMatchObject({
        code: 'repository_not_accessible',
      });
      gh.setFailure(503);
      await expect(repo.branchHead('release/1.0')).rejects.toMatchObject({
        code: 'github_unreachable',
        retryable: true,
      });
    });

    it('refuses a malformed repository name before calling GitHub', () => {
      expect(() => provider.openRepository(INSTALLATION, 'acme/../x/y')).toThrow();
      expect(gh.calls).toHaveLength(0);
    });
  });
});
