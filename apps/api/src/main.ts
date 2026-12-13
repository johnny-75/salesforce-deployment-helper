import 'reflect-metadata';
import { installLogRedaction } from '@sfdh/token-vault/redact';
import { createApp } from './app.factory.js';

// Before anything logs: tokens are redacted from everything written to stdout and stderr.
installLogRedaction();
const app = await createApp();
await app.listen(Number(process.env.API_PORT ?? 3000), '0.0.0.0');
