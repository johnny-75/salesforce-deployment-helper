import { RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import { parseCorsOrigins } from './cors.js';
import { AppErrorFilter } from './errors/app-error.filter.js';

/** Builds the configured app; used by main.ts and by integration tests. */
export async function createApp(): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter(), {
    ...(process.env.NODE_ENV === 'test' && { logger: false }),
  });
  // Product routes live under /v1; /health stays unversioned for load balancers.
  app.setGlobalPrefix('v1', { exclude: [{ path: 'health', method: RequestMethod.GET }] });
  app.useGlobalFilters(new AppErrorFilter());
  app.enableShutdownHooks();
  const corsOrigins = parseCorsOrigins(process.env.CORS_ORIGINS);
  if (corsOrigins.length > 0) {
    app.enableCors({ origin: corsOrigins });
  }
  return app;
}
