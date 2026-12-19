# Web app (`apps/web`) conventions

The team builds this app by hand together with each ticket's backend work. It is no longer generated in Lovable. Keep the look and the patterns below on every new screen, and reuse the shared components instead of writing new markup. When a pattern shows up a second time, move it into a shared component or hook and document it here.

## Architecture rules

- Plain client-side React + Vite SPA. TanStack Router uses file-based routes in `src/routes/`, mounted in `src/main.tsx`. No SSR, TanStack Start, server routes (`src/routes/api`) or `*.functions.ts`: every `/api/...` path belongs to the NestJS API, and a route here would shadow it.
- `pnpm build` emits static files to `dist/`. The dev server proxies `/api` to `http://localhost:3000` and strips the prefix. With `API_PROXY_TARGET` set, the `remoteApi` plugin in `vite.config.ts` forwards to a deployed API instead. App code never names an API host. nginx serves `dist/` with an `index.html` fallback.
- No database, Supabase or other backend. The UI reads and writes only through the API, with TanStack Query, because only workers may reach Salesforce, Git and S3.
- One API module per feature in `src/lib/<feature>-api.ts`. It holds the zod schemas, `queryOptions` (with `retry: false`), mutation functions, label maps, `canX(permissions)` helpers and pure status helpers such as `orgStatus`. Fetch only through `apiGet`/`apiPost`/`apiPatch`/`apiDelete` in `src/lib/api-client.ts`, always with a response schema. Test the pure helpers in `src/lib/<feature>-api.test.ts`.
- `docs/web-api-contract.md` lists endpoints the UI assumes but the API doesn't have yet (releases). When the API ships one, delete its entry; `apps/docs/pages/api/` is the reference.
- Every failure shown to a user is an `ApiError` with a cause and a next step, rendered by `ApiErrorPanel` (or `ExplainedNotice` for problems the API returns inside data).
- Session gating: `isPublicPath` in `src/lib/session.ts` decides which pages work without a session. The root gate in `src/routes/__root.tsx` and `sendToSignIn` in `src/router.tsx` send every `401 unauthenticated` or `mfa_required` to `/login`, so pages add no sign-in checks of their own.
- Use API permissions only to show or hide controls (`usePermission`). The API decides what is allowed.
- Secrets stay in page memory only: reset tokens, passwords, one-time links, authenticator secrets, recovery codes and SSO client secrets. Never put them in query caches, browser storage, logs or URLs. Reset sensitive mutations right away. Draw authenticator QR codes in the browser.
- Salesforce, GitHub and SSO approvals are full-page navigations to the URL the API returns (`useRedirectMutation`), never `fetch`. `returnTo` always passes through `safeReturnTo`. The New project wizard passes only `projectDraftId`; its progress lives in the API's draft, never in the URL or browser storage.
- The operator console (`/operator/...`) has its own gate (`OperatorGate`), frame (`OperatorShell`), sign-in redirect and API module (`src/lib/operator-api.ts`). Never use customer session queries or `AppShell` there.

## Look and feel

- **Tokens:** everything comes from the oklch variables in `src/styles.css` (`bg-card`, `text-muted-foreground`, `bg-primary`, `text-success`, `bg-warning/20`, `text-destructive` …). Never hard-code colours. Primary is teal (hue ~165) and the sidebar is dark teal. To add a semantic colour, define it in `:root` and `.dark` and register it in `@theme inline`.
- **Type:** Geist Variable for text and Geist Mono for IDs, SHAs, API versions, branch patterns and org IDs (`font-mono text-xs`).
- **Surfaces:** cards are `rounded-xl border bg-card shadow-xs` (`Panel`, `StatCard`). Inner items are `rounded-lg border p-3`/`p-4`. Empty states have a dashed border.
- **Page layout:** title row (`Page`), then usually a `StatGrid` of four `StatCard`s, then notices, then panels. Use two columns when the page has a side form or summary: `grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]`. Tables sit in `<Panel flush>`.
- **Status:** `StatusIndicator` (a coloured dot plus a label) for any state, with tones `success | warning | danger | neutral`. Keep the state → tone mapping in the feature's API module (`orgStatus`, `installationStatus`). `SeverityBadge`/`StateBadge` are for check findings and release states.
- **Icons:** lucide-react. Buttons put the icon first and let the button size it (`<Button><Plus />New project</Button>`). Decorative icons get `aria-hidden="true"`. Spin `RefreshCw`/`Loader` while busy.
- **Copy:** plain language, sentence case. Name things the way users see them ("Salesforce orgs", "Check again"). Busy labels end with an ellipsis character: "Checking…", "Opening GitHub…". Descriptions say why something matters ("so the app can't read the rest of your code"). An empty state says what to do next, with different text for people who can't act ("Ask a workspace admin to …").
- **Accessibility:** every icon-only button gets an `aria-label`. Repeated row buttons name their item (`aria-label={`Check ${orgLabel(org)} again`}`). Loading uses `role="status"` with a label. Errors use `role="alert"`. Long values use `break-words`/`break-all` and `min-w-0` so nothing overflows on small screens.
- **Responsive:** design for 360 px up to `max-w-screen-2xl`. Wrap action rows (`flex flex-wrap gap-2`). Tables scroll inside their panel.

## Shared building blocks (use these first)

| Need | Use | From |
| --- | --- | --- |
| Signed-in page frame | `AppShell` (mounted by the root gate). Add new pages to `GROUPS` in `app-shell.tsx` | `components/layout/app-shell.tsx` |
| Page body, card, stats, empty state | `Page` (`title`, `description`, `actions`, `back`), `Panel` (`title`, `description`, `action`, `flush`), `StatGrid` + `StatCard` (`tone`), `EmptyState` | `components/layout/page.tsx` |
| Back link above the title | `<BackLink to="/projects">Projects</BackLink>` in `Page`'s `back` | `components/layout/page.tsx` |
| Label/value details | `<Facts layout="stack" \| "grid">` + `<Fact label fallback>` | `components/layout/page.tsx` |
| Skeleton while loading | `<LoadingRows label rows rowHeight />` | `components/layout/page.tsx` |
| A query's loading → error → empty → content | `<QueryState query loading isEmpty empty>{(data) => …}</QueryState>`. Join two queries with `combineQueries(a, b)` from `lib/queries.ts` | `components/feedback/query-state.tsx` |
| An error with cause, next step and retry | `ApiErrorPanel` | `components/feedback/api-error-panel.tsx` |
| A problem the API explained in data (red stops, amber warns) | `ExplainedNotice` (`tone`, `title`, `cause`, `fix`) | `components/feedback/explained-notice.tsx` |
| "It worked" line | `SuccessNotice` | `components/feedback/success-notice.tsx` |
| Labelled input with a hint | `<Field label hint>{(props) => <Input {...props} … />}</Field>`, which wires up `id` and `aria-describedby` | `components/forms/field.tsx` |
| Radio/checkbox cards | `ChoiceGroup` (`legend`, grid `className`) + `ChoiceCard` (`title`, `detail` or `children`) | `components/forms/choice-card.tsx` |
| Plain select for filters | `NativeSelect` (Radix `Select` from `ui/select` when options need rich content) | `components/forms/native-select.tsx` |
| Status dot | `StatusIndicator` | `components/ui/status-indicator.tsx` |
| Primitives | shadcn/ui in `components/ui/*`: `Button`, `Badge`, `Dialog`, `AlertDialog`, `DropdownMenu`, `Table`, `Tooltip`, `Input`, `Textarea` … Don't edit them for one screen; wrap them | `components/ui/` |
| Route `<head>` | `head: pageHead("Projects", { description, noReferrer, operator })` | `lib/page-head.ts` |
| Dates, SHAs, counts | `formatDateTime`, `shortSha`, `plural` | `lib/format.ts` |
| Show controls by permission | `const manage = usePermission(canManageProjects)` | `hooks/use-permission.ts` |
| Leave for Salesforce/GitHub/SSO | `const start = useRedirectMutation(() => startX().then((r) => r.url))`; disable buttons with `start.leaving` | `hooks/use-redirect-mutation.ts` |
| Poll after "Check again"/"Sync" | `const { query, track, isWaiting } = useTrackedRefresh({ query, items, stamp, pollWhile })` | `hooks/use-tracked-refresh.ts` |

Feature components live in `components/<feature>/` (for example `connections/org-card.tsx` and `projects/org-choices.tsx`) when more than one page uses them. A component used by one route stays in that route file.

## A new page, step by step

1. Add `src/lib/<feature>-api.ts` with the schemas, `queryOptions`, mutations, labels and `canX`, plus tests for its pure helpers.
2. Add `src/routes/<path>.tsx` with `head: pageHead(...)`, then `Page` → `StatGrid` → notices → `QueryState` → `Panel`s.
3. Add it to `GROUPS` in `app-shell.tsx` (`managersOnly` if needed), and to `isPublicPath` only if it works signed out.
4. Mutations: `useMutation` + `ApiErrorPanel` with `onRetry`, and `invalidateQueries` on the feature's query-key prefix.
5. Run `pnpm --filter @sfdh/web typecheck && pnpm --filter @sfdh/web lint && pnpm --filter @sfdh/web test`.
