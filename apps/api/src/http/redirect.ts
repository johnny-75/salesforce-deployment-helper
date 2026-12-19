import type { AuthReply } from '../auth/principal.js';

/**
 * Sends the browser on with a 302, as every OAuth, SSO and GitHub callback does. The answer is
 * never cached and sends no Referer: callback URLs carry one-time codes and state values.
 * `cookie` is usually the cleared flow cookie that tied the round trip to this browser.
 */
export function redirectBrowser(
  reply: AuthReply,
  location: string,
  options: { cookie?: string | string[] } = {},
): void {
  if (options.cookie !== undefined) reply.header('set-cookie', options.cookie);
  reply
    .status(302)
    .header('location', location)
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'no-referrer')
    .send();
}
