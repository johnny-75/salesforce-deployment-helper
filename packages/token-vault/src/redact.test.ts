import { describe, expect, it } from 'vitest';
import { installLogRedaction, redact, redactDeep, REDACTED, registerSecret } from './redact.js';

describe('redact', () => {
  const tokens: [string, string][] = [
    ['Salesforce access token', '00D5g000004XyZa!AQ4AQFq7.abcdEFGHijklMNOPqrstUVWX_yz0123456789'],
    [
      'Salesforce refresh token',
      '5Aep861TSESvWeug_xvFHRBTTbf_YrTWgEyjBJo7Xi8WOVl1kQZbXxk3oYwN2dPp.Hq0z',
    ],
    ['GitHub installation token', 'ghs_16C7e42F292c6912E7710c838347Ae178B4a'],
    ['GitHub PAT', 'ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789'],
    [
      'GitHub fine-grained PAT',
      'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN',
    ],
    ['GitLab token', 'glpat-xxxxXXXXxxxxXXXX1234'],
    ['Bitbucket token', 'ATBBxJ8bPqRsTuVwXyZ0123456789abcd'],
    ['JWT', 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvOmFjbWUifQ.c2lnbmF0dXJlLXZhbHVl'],
    ['AWS access key', 'AKIAIOSFODNN7EXAMPLE'],
  ];

  it.each(tokens)('redacts a %s anywhere in a line', (_name, token) => {
    const line = `calling org with ${token} now`;
    expect(redact(line)).toBe(`calling org with ${REDACTED} now`);
  });

  it('redacts secret-named fields in query strings, JSON and key=value text', () => {
    expect(redact('grant_type=refresh_token&refresh_token=abc123def456&client_id=x')).toBe(
      `grant_type=refresh_token&refresh_token=${REDACTED}&client_id=x`,
    );
    expect(redact('{"access_token":"short-but-secret","instance_url":"https://x"}')).toBe(
      `{"access_token":"${REDACTED}","instance_url":"https://x"}`,
    );
    expect(redact('client_secret: hunter22')).toBe(`client_secret: ${REDACTED}`);
  });

  it('keeps the auth scheme but drops the credential', () => {
    expect(redact('Authorization: Bearer abc.def.ghi-123456')).toBe(
      `Authorization: Bearer ${REDACTED}`,
    );
  });

  it('redacts passwords in URLs and PEM private keys', () => {
    expect(redact('redis://user:p4ssw0rd@redis:6379')).toBe(`redis://user:${REDACTED}@redis:6379`);
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----';
    expect(redact(`key: ${pem}`)).not.toContain('MIIEow');
  });

  it('leaves ordinary log lines alone', () => {
    const line = 'deploy 0Af5g00000ABCDE succeeded for org 00D5g000004XyZa in 42s';
    expect(redact(line)).toBe(line);
  });

  it('redacts a registered secret of any shape until it is released', () => {
    const secret = 'plain looking value 42';
    const release = registerSecret(secret);
    expect(redact(`got ${secret}!`)).toBe(`got ${REDACTED}!`);
    const again = registerSecret(secret);
    release();
    expect(redact(secret)).toBe(REDACTED);
    again();
    release();
    expect(redact(secret)).toBe(secret);
  });
});

describe('redactDeep', () => {
  it('redacts secret-named keys and token-shaped strings at any depth (error-tracker events)', () => {
    const event = {
      message: 'refresh failed for 5Aep861TSESvWeug_xvFHRBTTbf_YrTWgEyjBJo7Xi8WOVl1kQZbXxk3o',
      request: { headers: { authorization: 'Bearer x', 'x-request-id': 'r1' } },
      extra: [{ refreshToken: 'anything', count: 2 }],
      exception: new Error('token ghs_16C7e42F292c6912E7710c838347Ae178B4a rejected'),
    };
    const out = redactDeep(event);
    expect(out.message).toBe(`refresh failed for ${REDACTED}`);
    expect(out.request.headers).toEqual({ authorization: REDACTED, 'x-request-id': 'r1' });
    expect(out.extra).toEqual([{ refreshToken: REDACTED, count: 2 }]);
    expect(out.exception.message).toBe(`token ${REDACTED} rejected`);
    expect(out.exception.stack).not.toContain('ghs_');
    expect(event.request.headers.authorization).toBe('Bearer x');
  });

  it('handles cycles', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    const out = redactDeep(a);
    expect(out.self).toBe(out);
  });
});

describe('installLogRedaction', () => {
  it('redacts strings and buffers written to the stream, once even if installed twice', () => {
    const written: string[] = [];
    const stream = {
      write: ((chunk: string | Uint8Array) => {
        written.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString());
        return true;
      }) as NodeJS.WriteStream['write'],
    };
    installLogRedaction([stream]);
    installLogRedaction([stream]);
    stream.write('token ghs_16C7e42F292c6912E7710c838347Ae178B4a\n');
    stream.write(Buffer.from('{"refresh_token":"abc"}\n'));
    expect(written).toEqual([`token ${REDACTED}\n`, `{"refresh_token":"${REDACTED}"}\n`]);
  });
});
