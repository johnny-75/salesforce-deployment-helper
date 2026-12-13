# Web app

- [x] Releases list and release check report, read from `/api/releases`.
- [x] Pull Sprint 1 backlog and API documentation from repository main at `bab130177e1320e6889b68cc8788406e454dd398`.
- [ ] SFDH-106 Password reset: public reset form verified against staging (password changed successfully; used link rejected). Admin link issuance still needs an authorized staging session.
- [x] SFDH-107 MFA recovery codes: email sign-in with code step, codes shown once at setup, recovery-code sign-in, Security page with codes left and "Generate new codes". Verified end to end against staging with a disposable account.
- [x] SFDH-104 sign-in screens: SSO discovery and "Sign in with SSO", invitation page, sign-out, signed-out redirect to `/login`. Email sign-in, sign-out, the redirect and invitation acceptance verified against staging; a real SSO sign-in (needs a workspace with an identity provider) is not yet verified.
- [ ] SFDH-201–205 Connections — API documentation is not shipped yet; depends on the API team.
- [ ] Confirm the assumed releases API shape with the real API (waits on the API team).
