import { randomUUID } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import { parseCorsOrigins } from './cors.js';
import { AppErrorFilter } from './errors/app-error.filter.js';

/** Builds the configured app; used by main.ts and by integration tests. */
export async function createApp(): Promise<NestFastifyApplication> {
  // Behind Caddy in staging/production: TRUST_PROXY=true makes request.ip the client's address.
  // Request IDs are UUIDs (not Fastify's per-process counter) because audit events keep them for
  // years. A client-sent ID is ignored, so it cannot be used to muddle the audit log.
  const adapter = new FastifyAdapter({
    trustProxy: process.env.TRUST_PROXY === 'true',
    genReqId: () => randomUUID(),
    requestIdHeader: false,
  });
  adapter.getInstance().addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  // SAML IdPs POST the assertion as an HTML form; Nest's adapter parses urlencoded bodies.
  // rawBody: GitHub webhooks are verified by an HMAC of the exact bytes received.
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    rawBody: true,
    ...(process.env.NODE_ENV === 'test' && { logger: false }),
  });
  // Product routes live under /v1; /health stays unversioned for load balancers.
  app.setGlobalPrefix('v1', { exclude: [{ path: 'health', method: RequestMethod.GET }] });
  app.useGlobalFilters(new AppErrorFilter());
  app.enableShutdownHooks();
  const corsOrigins = parseCorsOrigins(process.env.CORS_ORIGINS);
  if (corsOrigins.length > 0) {
    // credentials: the web app sends the session cookie with fetch(..., { credentials: 'include' }).
    app.enableCors({ origin: corsOrigins, credentials: true });
  }
  return app;
}
