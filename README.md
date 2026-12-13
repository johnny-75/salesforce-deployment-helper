# Salesforce Deployment Helper

@connector:github:"GitHub API" check the repo

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/cad9dce3-3559-4f88-8df2-819438ad2600).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

A plain client-side React + Vite single-page app. All data comes from the NestJS API under `/api/*`; this app has no server code.

```sh
npm i
npm run dev      # http://localhost:8080, proxies /api/* to http://localhost:3000 with the /api prefix stripped
API_PROXY_TARGET=https://staging.felizen.com/api npm run dev   # same, but /api goes to a deployed API (Lovable's preview does this by default)
npm run build    # static files in dist/
npm test
```

Serving `dist/` (for example with nginx) needs two rules: unknown paths fall back to `index.html` (`try_files $uri /index.html`), and `/api/` is proxied to the API service with the prefix stripped. The endpoints the UI expects are in `docs/web-api-contract.md`.
