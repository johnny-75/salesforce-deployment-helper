import 'reflect-metadata';
import { createApp } from './app.factory.js';

const app = await createApp();
await app.listen(Number(process.env.API_PORT ?? 3000), '0.0.0.0');
