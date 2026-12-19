import { describe, expect, it } from 'vitest';
import type { AuthReply } from '../auth/principal.js';
import { redirectBrowser } from './redirect.js';
import { stringFields } from './request-input.js';

function fakeReply() {
  const headers: Record<string, string | string[]> = {};
  const reply = {
    statusCode: 0,
    sent: false,
    headers,
    header(name: string, value: string | string[]) {
      headers[name] = value;
      return reply;
    },
    status(code: number) {
      reply.statusCode = code;
      return reply;
    },
    send() {
      reply.sent = true;
    },
  };
  return reply satisfies AuthReply;
}

describe('redirectBrowser', () => {
  it('sends an uncached 302 without a Referer and sets the cookie when given', () => {
    const reply = fakeReply();
    redirectBrowser(reply, 'https://app.example/settings', { cookie: 'flow=; Max-Age=0' });
    expect(reply.statusCode).toBe(302);
    expect(reply.sent).toBe(true);
    expect(reply.headers).toEqual({
      'set-cookie': 'flow=; Max-Age=0',
      location: 'https://app.example/settings',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    });
  });
});

describe('stringFields', () => {
  it('keeps only string values', () => {
    expect(stringFields({ code: 'abc', state: ['x', 'y'], n: 1 })).toEqual({ code: 'abc' });
    expect(stringFields(undefined)).toEqual({});
  });
});
