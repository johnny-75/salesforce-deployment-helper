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

- Run the active web application on the existing TanStack Start scaffold; imported framework versions must not replace its pinned packages.
- Keep shared deployment types and pure checks in `src/domain/sfdh` so they remain independent of hosting and user interfaces.
- Preserve the original monorepo under `source-repository` as non-executed reference; its Node daemons and CLI require separate hosting or installation.
- Health endpoints report only this application's availability; never imply that a healthy response verifies external services.
- Never add Supabase, Lovable Cloud or any database/backend; the UI reads and writes only through the team's HTTP API under `/api/...` with TanStack Query, because only their workers may reach Salesforce, Git and S3.
- Product and architecture references live in `docs/PRD.md` and `docs/technical-architecture.md`; follow them and `source-repository/backlog` for scope.
- Fetch `/api/...` only in the browser through `apiGet` in `src/lib/api-client.ts` with a zod schema, called from `useQuery` (never a loader or server function): relative URLs do not resolve during SSR and a server function would be an added backend.
- Every failure shown to a user is an `ApiError` with a cause and a next step, rendered by `ApiErrorPanel`.
- The endpoints the UI assumes are documented in `docs/web-api-contract.md`; change it together with the schemas in `src/lib/*-api.ts`.
