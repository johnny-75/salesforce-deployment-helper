<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

- This is a plain client-side React + Vite single-page app (TanStack Router file routing via `@tanstack/router-plugin`, mounted in `src/main.tsx`); never reintroduce TanStack Start, SSR, nitro or `@lovable.dev/vite-tanstack-config`, because it ships as static files in the team's monorepo.
- `npm run build` must emit static files to `dist/`; the dev server proxies `/api` to `http://localhost:3000` with the prefix stripped, and the static host must do the equivalent plus an `index.html` fallback.
- In Lovable's preview (or with `API_PROXY_TARGET` set) the dev server instead forwards `/api` to a deployed API through the `remoteApi` plugin in `vite.config.ts`; app code never names an API host, so the built app keeps calling relative `/api`.
- UI types live in `src/lib/types.ts` (temporary stand-in for the monorepo's shared packages) and pure report logic in `src/lib/release-report.ts`; the check engine, API, worker and CLI live only in the team's repository, never here.
- Add no server routes or server functions (no files under `src/routes/api`, no `*.functions.ts`): every `/api/...` path belongs to the team's API, and a route here would shadow it.
- Never add Supabase, Lovable Cloud or any database/backend; the UI reads and writes only through the team's HTTP API under `/api/...` with TanStack Query, because only their workers may reach Salesforce, Git and S3.
- Product and architecture references live in `docs/PRD.md` and `docs/technical-architecture.md`; follow them and the `backlog/` folder of the team's repository (johnny-75/salesforce-deployment-helper) for scope.
- Fetch `/api/...` only in the browser through `apiGet` in `src/lib/api-client.ts` with a zod schema, called from `useQuery` (never a server function): a server function would be an added backend.
- Every failure shown to a user is an `ApiError` with a cause and a next step, rendered by `ApiErrorPanel`.
- The endpoints the UI assumes are documented in `docs/web-api-contract.md`; change it together with the schemas in `src/lib/*-api.ts`.
- Browser mutations use `apiPost` with validated response schemas and TanStack Query mutations; session cookies and all authorization remain owned by the team's API.
- Password reset tokens, passwords, one-time links, authenticator secrets and recovery codes stay only in page memory; never persist them in query caches, browser storage or logs.
- Sign-in and MFA calls live in `src/lib/mfa-api.ts` and shared sign-in UI in `src/components/auth/`; draw the authenticator QR code in the browser, because the secret must not reach another service.
- Which pages work without a session is decided only by `isPublicPath` in `src/lib/session.ts`; the gate in `src/routes/__root.tsx` and `sendToSignIn` in `src/router.tsx` (wired to the query and mutation caches) send every `401 unauthenticated` or `mfa_required` to `/login`, so pages add no sign-in checks of their own.
- SSO starts and finishes as full-page navigations to URLs the API returns, never `fetch`; `returnTo` always passes through `safeReturnTo`, because an unchecked value is an open redirect.
- User management calls live in `src/lib/users-api.ts` and SSO management in `src/lib/sso-api.ts`; use API-provided permissions only to present controls, because the team's API owns authorization.
- SSO client secrets stay in form state and blank credential edits are omitted; reset sensitive mutations immediately and never cache provider credentials, because they must not survive navigation.
- The operator console (`/operator/...`) has its own gate (`OperatorGate` in `__root.tsx`), frame (`OperatorShell`), sign-in redirect and API module `src/lib/operator-api.ts`; never use customer session queries or `AppShell` there, because a customer session must never open it.
- Signed-in pages render inside `AppShell` (`src/components/layout/app-shell.tsx`, mounted by the root gate) and build their body from `Page`, `Panel` and `StatCard` in `layout/page.tsx`; a new page adds its entry to `GROUPS` there, and public pages use `AuthShell`, so every screen shares one frame.
- Org and repository calls live in `src/lib/connections-api.ts`, projects and the New project wizard in `src/lib/projects-api.ts`; Salesforce and GitHub approvals are full-page navigations to the URL the API returns, and the wizard passes only `projectDraftId`, because wizard progress lives in the API's draft, never in the URL or browser storage.
- Use `StatusIndicator` from `components/ui/status-indicator.tsx` for labeled status dots with explicit semantic tones; sharing the primitive keeps existing and new screens consistent without guessing API states.
