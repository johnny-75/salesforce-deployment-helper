# Web app (`@sfdh/web`)

The React + Vite single-page app for the Salesforce Prod Deployment Helper. All data comes from the NestJS API under `/api/*`. This app has no server code.

```sh
pnpm --filter @sfdh/web dev     # http://localhost:8080; /api/* goes to http://localhost:3000 with the prefix stripped
API_PROXY_TARGET=https://staging.felizen.com/api pnpm --filter @sfdh/web dev   # /api goes to a deployed API instead
pnpm --filter @sfdh/web build   # static files in dist/
pnpm --filter @sfdh/web test
```

Serving `dist/` (nginx, see `nginx.conf`) needs two rules: unknown paths fall back to `index.html` (`try_files $uri /index.html`), and `/api/` is proxied to the API service with the prefix stripped.

Conventions, the design system and the shared components are in [CLAUDE.md](CLAUDE.md).
