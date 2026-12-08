# Original repository

Source: https://github.com/johnny-75/salesforce-deployment-helper
Imported commit: 3b7412b78448ca175fd3020bf733013b6ebb93ca

This directory preserves the original monorepo for reference and separate deployment. It is not bundled or executed by the Lovable application. Environment files, local service credentials, and repository metadata were excluded.

The active web page lives at `/`. The NestJS health response is now served by TanStack endpoints at `/health` and `/api/health`; use `/api/public/health` for external checks on published sites because it bypasses site authentication. All return `{ "status": "ok" }` and indicate application availability only, not Redis, Salesforce, GitHub, or storage connectivity.

The original BullMQ worker requires a separately hosted Node process and Redis. No release processors exist in the source yet. The CLI remains standalone in `apps/cli`; it is not installed or hosted by Lovable. Its only command is `ping`.

The pure check engine, shared types, and client scaffolds are imported into `src/domain/sfdh` in the active application. Their original tests run with the project's test suite.

There is no application schema, persisted data, login flow, or live Salesforce/GitHub/S3 integration in this source. Those capabilities are planned in the backlog, not implemented. The local Postgres/MinIO Docker configuration was omitted because it contains local credentials and no application currently uses those services.

Importing these files does not connect Git sync to the original repository. Lovable Git sync creates a new repository rather than linking an existing one.
At commit 3b7412b the repository removed `apps/web`; the Lovable application at the project root is the web app.
