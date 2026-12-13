/**
 * Removes one-time link tokens from text before it is logged. Applied to every email log line
 * and error message, so a token never reaches the logs even if an SMTP server echoes it back.
 */
const LINK_TOKEN = /(\/(?:invite|reset-password)\/)[A-Za-z0-9_-]+/g;

export function redactTokens(text: string, ...secrets: string[]): string {
  let out = text.replace(LINK_TOKEN, '$1[redacted]');
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join('[redacted]');
  }
  return out;
}
