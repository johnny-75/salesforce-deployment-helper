import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { installUrl, loadGitHubAppConfig, validWebhookSignature } from './github-app.js';

const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: 'test',
  GITHUB_APP_SLUG: 'sfdh',
  GITHUB_APP_CLIENT_ID: 'Iv1.abc',
  GITHUB_APP_CLIENT_SECRET: 'secret',
  ...extra,
});

describe('GitHub App config', () => {
  it('defaults to github.com and builds the callback URL from the API URL', () => {
    const config = loadGitHubAppConfig('https://api.example.com', env());
    expect(config).toMatchObject({
      webUrl: 'https://github.com',
      apiUrl: 'https://api.github.com',
      callbackUrl: 'https://api.example.com/v1/git-installations/github/callback',
      webhookSecret: null,
    });
    expect(installUrl(config, 'state-1')).toBe(
      'https://github.com/apps/sfdh/installations/new?state=state-1',
    );
  });

  it('accepts GitHub Enterprise Server URLs and trims trailing slashes', () => {
    const config = loadGitHubAppConfig(
      'https://api.example.com',
      env({
        GITHUB_URL: 'https://ghe.acme.com///',
        GITHUB_API_URL: 'https://ghe.acme.com/api/v3/',
      }),
    );
    expect(config.webUrl).toBe('https://ghe.acme.com');
    expect(config.apiUrl).toBe('https://ghe.acme.com/api/v3');
  });

  it('refuses plain-http GitHub hosts outside tests, and odd app slugs', () => {
    expect(() =>
      loadGitHubAppConfig('https://api', {
        ...env(),
        NODE_ENV: 'production',
        GITHUB_URL: 'http://github.com',
      }),
    ).toThrow(/https/);
    expect(() => loadGitHubAppConfig('https://api', env({ GITHUB_APP_SLUG: '../evil' }))).toThrow(
      /GITHUB_APP_SLUG/,
    );
  });
});

describe('webhook signatures', () => {
  const body = Buffer.from('{"action":"removed"}');
  const sign = (secret: string, raw: Buffer) =>
    `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

  it('accepts the HMAC of the exact body', () => {
    expect(validWebhookSignature('s3cret', body, sign('s3cret', body))).toBe(true);
  });

  it('refuses another secret, another body, a missing or malformed header', () => {
    expect(validWebhookSignature('s3cret', body, sign('other', body))).toBe(false);
    expect(
      validWebhookSignature('s3cret', Buffer.from('{"action":"added"}'), sign('s3cret', body)),
    ).toBe(false);
    expect(validWebhookSignature('s3cret', body, undefined)).toBe(false);
    expect(validWebhookSignature('s3cret', body, 'sha1=abc')).toBe(false);
    expect(validWebhookSignature('s3cret', body, 'sha256=zz')).toBe(false);
  });
});
