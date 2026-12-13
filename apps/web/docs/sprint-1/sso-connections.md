# SSO connections endpoints

A workspace's identity providers: list, add, change and remove them, and verify the email domains that route sign-in to them. **Module:** [Sign-in, MFA and SSO](/modules/sign-in)

**Permission:** `users.manage` (admins only) for every endpoint on this page, because connections decide who can sign in.

## Connection object

Every endpoint returns connections in this shape. The OIDC client secret is never returned. This example has a verified domain whose DNS record has gone missing.

```json
{
  "id": "02097bf4-a6cf-4375-8cfb-0ea7a8207903",
  "name": "Azure AD",
  "protocol": "saml",
  "enabled": true,
  "enforced": false,
  "domains": [
    {
      "domain": "acme.co.uk",
      "status": "verified",
      "txtRecord": {
        "name": "_sfdh-verification.acme.co.uk",
        "value": "sfdh-verification=07ecz9GGz6bdH0yj_6Y0_ieXhoNZgK5hREY6g98sUfw"
      },
      "verifiedAt": "2026-12-12T04:34:55.060Z",
      "lastCheckedAt": "2026-12-13T04:34:55.060Z",
      "lastCheckResult": "missing",
      "recordMissingSince": "2026-12-13T04:34:55.060Z",
      "verificationLostAt": null,
      "warning": {
        "code": "record_missing",
        "cause": "The verification TXT record at _sfdh-verification.acme.co.uk has been missing since 2026-12-13.",
        "fix": "Publish the record again. If it is still missing on 2026-12-20, the domain goes back to pending and its users can no longer find SSO by email."
      }
    }
  ],
  "oidc": null,
  "saml": {
    "entryPoint": "https://login.microsoftonline.com/0f1e2d3c/saml2",
    "idpIssuer": "https://sts.windows.net/0f1e2d3c/",
    "idpCertFingerprint": "5E:F1:D1:23:5C:D4:5B:0D:1B:46:8E:19:B7:27:AB:15:39:20:6E:49:CF:8A:8A:EC:DE:81:A3:3E:73:27:E8:61",
    "idpCertExpiresAt": "2046-12-07T08:57:06.000Z",
    "spEntityId": "http://localhost:3000/v1/auth/sso/saml/02097bf4-a6cf-4375-8cfb-0ea7a8207903/metadata",
    "acsUrl": "http://localhost:3000/v1/auth/sso/saml/02097bf4-a6cf-4375-8cfb-0ea7a8207903/acs",
    "metadataUrl": "http://localhost:3000/v1/auth/sso/saml/02097bf4-a6cf-4375-8cfb-0ea7a8207903/metadata"
  },
  "createdAt": "2026-12-13T04:34:54.267Z",
  "updatedAt": "2026-12-13T04:34:54.267Z"
}
```

| Field                     | Type                       | Description                                                                                                                                |
| ------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                      | string (UUID)              | Connection ID.                                                                                                                             |
| `name`                    | string                     | Label shown to admins, e.g. "Okta".                                                                                                        |
| `protocol`                | string                     | `oidc` or `saml`. Can't be changed after creation.                                                                                         |
| `enabled`                 | boolean                    | When `false`, nobody can sign in through it, and its domains aren't offered SSO.                                                           |
| `enforced`                | boolean                    | When `true` (and enabled, with at least one **verified** domain), password sign-in is refused for everyone in the workspace except admins. |
| `domains`                 | array                      | [Domain objects](#domain-object): email domains claimed for this connection, sorted by name.                                               |
| `oidc`                    | object \| null             | Set for OIDC connections, `null` for SAML.                                                                                                 |
| `oidc.issuer`             | string (URL)               | The IdP's issuer URL. Its `/.well-known/openid-configuration` is read at sign-in.                                                          |
| `oidc.clientId`           | string                     | Client ID of the app registered in the IdP.                                                                                                |
| `oidc.hasClientSecret`    | boolean                    | Whether a client secret is stored. The secret itself is never returned.                                                                    |
| `oidc.redirectUri`        | string (URL)               | Register this as the redirect URI in the IdP.                                                                                              |
| `saml`                    | object \| null             | Set for SAML connections, `null` for OIDC.                                                                                                 |
| `saml.entryPoint`         | string (URL)               | The IdP's single sign-on URL (HTTP-Redirect binding).                                                                                      |
| `saml.idpIssuer`          | string \| null             | The IdP's entity ID. When set, responses from any other issuer are refused.                                                                |
| `saml.idpCertFingerprint` | string \| null             | SHA-256 fingerprint of the stored IdP signing certificate. Compare it with the IdP console.                                                |
| `saml.idpCertExpiresAt`   | string (date-time) \| null | When the IdP certificate expires. Sign-in stops working after this date until it's replaced.                                               |
| `saml.spEntityId`         | string (URL)               | This app's entity ID (audience). Give it to the IdP.                                                                                       |
| `saml.acsUrl`             | string (URL)               | Assertion consumer service URL (HTTP-POST). Give it to the IdP.                                                                            |
| `saml.metadataUrl`        | string (URL)               | SP metadata to import into the IdP instead of typing the two URLs above.                                                                   |
| `createdAt`               | string (date-time)         | When the connection was added.                                                                                                             |
| `updatedAt`               | string (date-time)         | When it last changed.                                                                                                                      |

## Domain object

An email domain the workspace claims for a connection. A new domain is `pending`. It becomes `verified` once the worker finds its TXT record in DNS, after you ask with [verify a domain](#verify-a-domain) or at the hourly re-check. Only verified domains send users to SSO when they type their email, and only they make `enforced` take effect.

Several workspaces may hold pending claims on the same domain, each with its own record value. The first to verify gets the domain; the other claims are removed (each workspace's audit log records it). A domain verified by another workspace can't be added.

| Field                | Type                       | Description                                                                                                                                                      |
| -------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`             | string                     | Lower-case domain, e.g. `acme.com`. Each covers that exact domain: add subdomains such as `eu.acme.com` separately.                                              |
| `status`             | string                     | `pending` or `verified`.                                                                                                                                         |
| `txtRecord.name`     | string                     | DNS name to publish the TXT record at: `_sfdh-verification.<domain>`.                                                                                            |
| `txtRecord.value`    | string                     | Exact TXT value: `sfdh-verification=<token>`. The token is fixed for this workspace and domain (removing and re-adding the domain keeps it). Keep it published.  |
| `verifiedAt`         | string (date-time) \| null | When the domain was verified. `null` while pending.                                                                                                              |
| `lastCheckedAt`      | string (date-time) \| null | When the worker last looked the record up. `null` until the first check.                                                                                         |
| `lastCheckResult`    | string \| null             | `found` (the record holds this workspace's value), `missing` (no such record or value), `lookup_failed` (DNS didn't answer; nothing changed), or `null`.         |
| `recordMissingSince` | string (date-time) \| null | Verified domains only: when checks stopped finding the record. Seven days later the domain goes back to `pending`. Cleared as soon as the record is found again. |
| `verificationLostAt` | string (date-time) \| null | When the domain last went back to `pending` because its record was gone. Cleared on the next verification.                                                       |
| `warning`            | object \| null             | Something to act on, with `code`, `cause` and `fix` (table below). `null` when all is well, including a new domain not checked yet.                              |

| `warning.code`      | When                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------- |
| `record_not_found`  | Pending, and the last check found no record with this workspace's value.                |
| `record_missing`    | Verified, but the record has been missing since `recordMissingSince` (7-day countdown). |
| `verification_lost` | Back to pending after the record was gone for 7 days.                                   |
| `lookup_failed`     | The last DNS lookup got no answer (timeout or server failure). Nothing changed.         |

## List connections

`GET /v1/sso-connections` returns the caller's workspace's connections, oldest first.

### Request

```http
GET /v1/sso-connections
Cookie: sfdh_session=…
```

### Response: 200 OK

```json
{
  "connections": [
    {
      "id": "b21defa2-b9bf-40bd-bb5a-586f5382ce6e",
      "name": "Okta",
      "protocol": "oidc",
      "enabled": true,
      "enforced": false,
      "domains": [
        {
          "domain": "acme.com",
          "status": "pending",
          "txtRecord": {
            "name": "_sfdh-verification.acme.com",
            "value": "sfdh-verification=nSd0DAdGHz-7t6DztWE0vAO-d-oRgxASRtS-nnoD04I"
          },
          "verifiedAt": null,
          "lastCheckedAt": null,
          "lastCheckResult": null,
          "recordMissingSince": null,
          "verificationLostAt": null,
          "warning": null
        }
      ],
      "oidc": {
        "issuer": "https://acme.okta.com/oauth2/default",
        "clientId": "0oa1b2c3d4e5f6g7h8i9",
        "hasClientSecret": true,
        "redirectUri": "http://localhost:3000/v1/auth/sso/oidc/callback"
      },
      "saml": null,
      "createdAt": "2026-12-12T09:12:20.918Z",
      "updatedAt": "2026-12-12T09:12:20.918Z"
    }
  ]
}
```

| Field         | Type  | Description                                               |
| ------------- | ----- | --------------------------------------------------------- |
| `connections` | array | [Connection objects](#connection-object), by `createdAt`. |

## Create a connection

`POST /v1/sso-connections`. The body depends on `protocol`.

### Request: OIDC

```http
POST /v1/sso-connections
Content-Type: application/json
Cookie: sfdh_session=…

{
  "protocol": "oidc",
  "name": "Okta",
  "issuer": "https://acme.okta.com/oauth2/default",
  "clientId": "0oa1b2c3d4e5f6g7h8i9",
  "clientSecret": "s3cr3t-from-okta",
  "domains": ["acme.com"],
  "enforced": false
}
```

### Request: SAML

```http
POST /v1/sso-connections
Content-Type: application/json
Cookie: sfdh_session=…

{
  "protocol": "saml",
  "name": "Azure AD",
  "entryPoint": "https://login.microsoftonline.com/0f1e2d3c/saml2",
  "idpIssuer": "https://sts.windows.net/0f1e2d3c/",
  "idpCert": "-----BEGIN CERTIFICATE-----\nMIIDEzCCAfugAwIBAgIU…\n-----END CERTIFICATE-----\n",
  "domains": ["acme.co.uk"]
}
```

| Field          | Type     | Required       | Rules                                                                | Description                                                                                                                                                   |
| -------------- | -------- | -------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocol`     | string   | Yes            | `oidc` or `saml`                                                     | Which protocol the IdP uses.                                                                                                                                  |
| `name`         | string   | Yes            | 1–100 characters                                                     | Label for admins.                                                                                                                                             |
| `domains`      | string[] | No             | Up to 50 domains like `example.com`; lower-cased, duplicates removed | Email domains to claim for this connection. Each starts `pending` until [verified](#verify-a-domain). Default `[]` (then only sign-in by workspace finds it). |
| `enabled`      | boolean  | No             | Default `true`                                                       | See the [connection object](#connection-object).                                                                                                              |
| `enforced`     | boolean  | No             | Default `false`                                                      | Turn off password sign-in for non-admins.                                                                                                                     |
| `issuer`       | string   | OIDC only, yes | `https://` URL                                                       | The IdP's issuer URL.                                                                                                                                         |
| `clientId`     | string   | OIDC only, yes | 1–500 characters                                                     | Client ID.                                                                                                                                                    |
| `clientSecret` | string   | OIDC only, yes | 1–4000 characters                                                    | Client secret. Stored encrypted (AES-256-GCM); never returned.                                                                                                |
| `entryPoint`   | string   | SAML only, yes | `https://` URL                                                       | The IdP's single sign-on URL.                                                                                                                                 |
| `idpIssuer`    | string   | SAML only, no  | 1–1000 characters                                                    | The IdP's entity ID. Recommended.                                                                                                                             |
| `idpCert`      | string   | SAML only, yes | An X.509 certificate, PEM or bare base64                             | The IdP's signing certificate.                                                                                                                                |

### Response: 201 Created

The new [connection](#connection-object).

```json
{
  "id": "b21defa2-b9bf-40bd-bb5a-586f5382ce6e",
  "name": "Okta",
  "protocol": "oidc",
  "enabled": true,
  "enforced": false,
  "domains": [
    {
      "domain": "acme.com",
      "status": "pending",
      "txtRecord": {
        "name": "_sfdh-verification.acme.com",
        "value": "sfdh-verification=nSd0DAdGHz-7t6DztWE0vAO-d-oRgxASRtS-nnoD04I"
      },
      "verifiedAt": null,
      "lastCheckedAt": null,
      "lastCheckResult": null,
      "recordMissingSince": null,
      "verificationLostAt": null,
      "warning": null
    }
  ],
  "oidc": {
    "issuer": "https://acme.okta.com/oauth2/default",
    "clientId": "0oa1b2c3d4e5f6g7h8i9",
    "hasClientSecret": true,
    "redirectUri": "http://localhost:3000/v1/auth/sso/oidc/callback"
  },
  "saml": null,
  "createdAt": "2026-12-13T04:33:25.553Z",
  "updatedAt": "2026-12-13T04:33:25.553Z"
}
```

The issuer and certificate aren't contacted when you save. Test the connection by signing in with it. Then publish each domain's `txtRecord` in DNS and [verify the domain](#verify-a-domain); until then users can still sign in through SSO by workspace, but not by typing their email.

### Errors

| Status | `code`        | When                                                         | Example `cause`                                                                           |
| ------ | ------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| 400    | `bad_request` | Invalid fields, a non-https URL or an unreadable certificate | `The request was not valid (idpCert: must be the IdP’s X.509 signing certificate (PEM)).` |
| 403    | `forbidden`   | The caller isn't an admin                                    | `Your role (developer) cannot invite users or change roles.`                              |
| 409    | `conflict`    | Another workspace has verified a domain                      | `The email domain acme.com is already verified for single sign-on by another workspace.`  |
| 409    | `conflict`    | A domain is on another connection of this workspace          | `One of these email domains is already used by another SSO connection in this workspace.` |

## Change a connection

`PATCH /v1/sso-connections/{id}` changes only the fields you send. `domains`, when sent, replaces the whole list: domains you keep keep their status, new ones start `pending`, and removed ones are deleted (one `sso_domain.removed` audit event each). To move a domain to another connection, remove it here and add it there; its record value stays the same, and it is verified again at the next check. Send `clientSecret` or `idpCert` to rotate them.

### Request

```http
PATCH /v1/sso-connections/b21defa2-b9bf-40bd-bb5a-586f5382ce6e
Content-Type: application/json
Cookie: sfdh_session=…

{ "enforced": true }
```

| Parameter                                                 | In   | Description                                                 |
| --------------------------------------------------------- | ---- | ----------------------------------------------------------- |
| `id`                                                      | path | The connection to change.                                   |
| `name`, `domains`, `enabled`, `enforced`                  | body | Any protocol. Same rules as [create](#create-a-connection). |
| `issuer`, `clientId`, `clientSecret`                      | body | OIDC connections only.                                      |
| `entryPoint`, `idpIssuer` (or `null` to clear), `idpCert` | body | SAML connections only.                                      |

Unknown fields are refused, so typos don't go unnoticed.

### Response: 200 OK

The updated [connection](#connection-object).

```json
{
  "id": "b21defa2-b9bf-40bd-bb5a-586f5382ce6e",
  "name": "Okta",
  "protocol": "oidc",
  "enabled": true,
  "enforced": true,
  "domains": [
    {
      "domain": "acme.com",
      "status": "pending",
      "txtRecord": {
        "name": "_sfdh-verification.acme.com",
        "value": "sfdh-verification=nSd0DAdGHz-7t6DztWE0vAO-d-oRgxASRtS-nnoD04I"
      },
      "verifiedAt": null,
      "lastCheckedAt": null,
      "lastCheckResult": null,
      "recordMissingSince": null,
      "verificationLostAt": null,
      "warning": null
    }
  ],
  "oidc": {
    "issuer": "https://acme.okta.com/oauth2/default",
    "clientId": "0oa1b2c3d4e5f6g7h8i9",
    "hasClientSecret": true,
    "redirectUri": "http://localhost:3000/v1/auth/sso/oidc/callback"
  },
  "saml": null,
  "createdAt": "2026-12-13T04:33:25.553Z",
  "updatedAt": "2026-12-13T04:33:26.201Z"
}
```

### Errors

| Status | `code`        | When                                             | Example `cause`                                                                           |
| ------ | ------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| 400    | `bad_request` | A field of the other protocol, or invalid values | `entryPoint cannot be set on an OIDC connection.`                                         |
| 403    | `forbidden`   | The caller isn't an admin                        | `Your role (developer) cannot invite users or change roles.`                              |
| 404    | `not_found`   | No such connection in the caller's workspace     | `The SSO connection was not found.`                                                       |
| 409    | `conflict`    | Another workspace has verified a domain          | `The email domain acme.com is already verified for single sign-on by another workspace.`  |
| 409    | `conflict`    | A domain is on another connection of this one    | `One of these email domains is already used by another SSO connection in this workspace.` |

## Verify a domain

`POST /v1/sso-connections/{id}/domains/{domain}/verify` checks the domain's TXT record now, instead of waiting for the hourly re-check. The API queues the check and answers straight away; the worker looks the record up (usually within a few seconds). Read the connection again with [list connections](#list-connections) to see the result in the [domain object](#domain-object): `status`, `lastCheckedAt`, `lastCheckResult` and `warning`.

Before calling it, publish a TXT record at `txtRecord.name` with the value `txtRecord.value`, at your DNS provider. New records can take a while to appear; if the check doesn't find it, try again later, or let the hourly re-check pick it up.

Every request is recorded in the audit log: `sso_domain.verified` when it succeeds, `sso_domain.verification_failed` (with `reason` `record_not_found` or `lookup_failed`) when it doesn't.

### Request

```http
POST /v1/sso-connections/97885ac3-26e9-4625-b0af-753f29b82d90/domains/example.com/verify
Cookie: sfdh_session=…
```

| Parameter | In   | Description                                                    |
| --------- | ---- | -------------------------------------------------------------- |
| `id`      | path | The connection the domain is on.                               |
| `domain`  | path | The domain, e.g. `example.com` (case doesn't matter). No body. |

### Response: 202 Accepted

```json
{
  "domain": {
    "domain": "example.com",
    "status": "pending",
    "txtRecord": {
      "name": "_sfdh-verification.example.com",
      "value": "sfdh-verification=IC6azzKZWCOKc_rOgxgrsHUjWju7CJCinYDdKy64pi4"
    },
    "verifiedAt": null,
    "lastCheckedAt": null,
    "lastCheckResult": null,
    "recordMissingSince": null,
    "verificationLostAt": null,
    "warning": null
  },
  "check": "queued"
}
```

| Field    | Type   | Description                                                          |
| -------- | ------ | -------------------------------------------------------------------- |
| `domain` | object | The [domain](#domain-object) as it was when the check was queued.    |
| `check`  | string | Always `queued`. Asking again while a check is queued adds no other. |

A moment later, with no record published, the connection shows:

```json
{
  "domain": "example.com",
  "status": "pending",
  "txtRecord": {
    "name": "_sfdh-verification.example.com",
    "value": "sfdh-verification=IC6azzKZWCOKc_rOgxgrsHUjWju7CJCinYDdKy64pi4"
  },
  "verifiedAt": null,
  "lastCheckedAt": "2026-12-13T04:32:22.376Z",
  "lastCheckResult": "missing",
  "recordMissingSince": null,
  "verificationLostAt": null,
  "warning": {
    "code": "record_not_found",
    "cause": "No TXT record with this workspace’s value was found at _sfdh-verification.example.com.",
    "fix": "Publish the record exactly as shown, then verify again. New DNS records can take up to an hour to appear; the domain is also re-checked every hour."
  }
}
```

### Errors

| Status | `code`                     | When                                          | Example `cause`                                                                 |
| ------ | -------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------- |
| 400    | `bad_request`              | `domain` isn't a domain name                  | `The request was not valid (must be a domain like example.com).`                |
| 403    | `forbidden`                | The caller isn't an admin                     | `Your role (developer) cannot invite users or change roles.`                    |
| 404    | `not_found`                | No such connection, or the domain isn't on it | `The domain acme.org on this SSO connection was not found.`                     |
| 503    | `domain_check_unavailable` | The job queue (Redis) can't be reached        | `The domain check could not be started because the job queue is not reachable.` |

## Remove a connection

`DELETE /v1/sso-connections/{id}` removes the connection and its domains (one `sso_domain.removed` audit event each), and cancels SSO sign-ins in progress through it. Existing sessions stay valid; use [forced sign-out](/api/users#sign-a-user-out-everywhere) to end them.

Before removing the last connection, make sure users have another way in: SSO-only users have no password.

### Request

```http
DELETE /v1/sso-connections/b21defa2-b9bf-40bd-bb5a-586f5382ce6e
Cookie: sfdh_session=…
```

### Response: 204 No Content

No body.

### Errors

| Status | `code`      | When                                         |
| ------ | ----------- | -------------------------------------------- |
| 403    | `forbidden` | The caller isn't an admin                    |
| 404    | `not_found` | No such connection in the caller's workspace |
