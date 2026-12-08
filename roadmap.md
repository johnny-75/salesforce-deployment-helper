# Web app
- [x] Releases list and release check report, read from `/api/releases`.
- [ ] Confirm the assumed API shape in `docs/web-api-contract.md` with the real API (waits on the API team).
- [ ] Release actions (run checks, override, approve, deploy) — not requested yet.

# Repository import
- [ ] Worker hosting: requires an external Node service and Redis.
- [ ] CLI verification: requires standalone installation outside Lovable.
- [ ] Git sync: the original repository cannot be linked; a new sync repository must be connected by the user if needed.
