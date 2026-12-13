/**
 * SMTP settings from the environment, so the provider can change without code changes:
 * Hostinger on staging and production, Mailpit (catches everything, sends nothing) locally.
 */
export interface SmtpConfig {
  host: string;
  port: number;
  /** Implicit TLS from the first byte (port 465). Otherwise STARTTLS is used when offered. */
  secure: boolean;
  user?: string | undefined;
  password?: string | undefined;
  /** Fixed sender, e.g. `Salesforce Prod Deployment Helper <no-reply@felizen.com>`. */
  from: string;
  /** Base URL of the web app; links in emails are built from it. */
  appUrl: string;
}

/** Defaults point at Mailpit from docker-compose.yml, so local email never leaves the machine. */
const LOCAL = {
  host: 'localhost',
  port: 1025,
  from: 'Salesforce Prod Deployment Helper <no-reply@localhost>',
};

export function smtpConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SmtpConfig {
  const production = env.NODE_ENV === 'production';
  const missing = ['SMTP_HOST', 'EMAIL_FROM', 'APP_URL'].filter((name) => !env[name]?.trim());
  if (production && missing.length > 0) {
    throw new Error(`${missing.join(', ')} not set. The worker sends invitation emails over SMTP.`);
  }
  const port = Number(env.SMTP_PORT?.trim() || (production ? 465 : LOCAL.port));
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`SMTP_PORT must be a port number, not "${env.SMTP_PORT}".`);
  }
  const secureSetting = env.SMTP_SECURE?.trim().toLowerCase();
  const secure = secureSetting ? secureSetting === 'true' : port === 465;
  const user = env.SMTP_USER?.trim() || undefined;
  const password = env.SMTP_PASSWORD || undefined;
  if (user && !password) throw new Error('SMTP_USER is set but SMTP_PASSWORD is not.');
  return {
    host: env.SMTP_HOST?.trim() || LOCAL.host,
    port,
    secure,
    user,
    password,
    from: env.EMAIL_FROM?.trim() || LOCAL.from,
    appUrl: (env.APP_URL?.trim() || 'http://localhost:8080').replace(/\/+$/, ''),
  };
}
