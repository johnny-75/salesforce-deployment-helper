# SSO connections endpoints

A workspace's identity providers: list, add, change and remove them. **Module:** [Sign-in, MFA and SSO](/modules/sign-in)

**Permission:** `users.manage` (admins only) for every endpoint on this page, because connections decide who can sign in.

## Connection object

Every endpoint returns connections in this shape. The OIDC client secret is never returned.

```json
{
  "id": "cc430dd6-7818-4087-aa0d-89f82f05fd36",
  "name": "Azure AD",
  "protocol": "saml",
  "enabled": true,
  "enforced": false,
  "domains": ["acme.co.uk"],
  "oidc": null,
  "saml": {
    "entryPoint": "https://login.microsoftonline.com/0f1e2d3c/saml2",
    "idpIssuer": "https://sts.windows.net/0f1e2d3c/",
    "idpCertFingerprint": "5E:F1:D1:23:5C:D4:5B:0D:1B:46:8E:19:B7:27:AB:15:39:20:6E:49:CF:8A:8A:EC:DE:81:A3:3E:73:27:E8:61",
    "idpCertExpiresAt": "2046-12-07T08:57:06.000Z",
    "spEntityId": "http://localhost:3000/v1/auth/sso/saml/cc430dd6-7818-4087-aa0d-89f82f05fd36/metadata",
    "acsUrl": "http://localhost:3000/v1/auth/sso/saml/cc430dd6-7818-4087-aa0d-89f82f05fd36/acs",
    "metadataUrl": "http://localhost:3000/v1/auth/sso/saml/cc430dd6-7818-4087-aa0d-89f82f05fd36/metadata"
  },
  "createdAt": "2026-12-12T09:12:21.146Z",
  "updatedAt": "2026-12-12T09:12:21.146Z"
}
```

| Field                     | Type                       | Description                                                                                                            |
| ------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `id`                      | string (UUID)              | Connection ID.                                                                                                         |
| `name`                    | string                     | Label shown to admins, e.g. "Okta".                                                                                    |
| `protocol`                | string                     | `oidc` or `saml`. Can't be changed after creation.                                                                     |
| `enabled`                 | boolean                    | When `false`, nobody can sign in through it, and its domains aren't offered SSO.                                       |
| `enforced`                | boolean                    | When `true` (and enabled), password sign-in is refused for everyone in the workspace except admins.                    |
| `domains`                 | string[]                   | Email domains routed to this connection, lower-case, sorted. A domain belongs to one connection across all workspaces. |
| `oidc`                    | object \| null             | Set for OIDC connections, `null` for SAML.                                                                             |
| `oidc.issuer`             | string (URL)               | The IdP's issuer URL. Its `/.well-known/openid-configuration` is read at sign-in.                                      |
| `oidc.clientId`           | string                     | Client ID of the app registered in the IdP.                                                                            |
| `oidc.hasClientSecret`    | boolean                    | Whether a client secret is stored. The secret itself is never returned.                                                |
| `oidc.redirectUri`        | string (URL)               | Register this as the redirect URI in the IdP.                                                                          |
| `saml`                    | object \| null             | Set for SAML connections, `null` for OIDC.                                                                             |
| `saml.entryPoint`         | string (URL)               | The IdP's single sign-on URL (HTTP-Redirect binding).                                                                  |
| `saml.idpIssuer`          | string \| null             | The IdP's entity ID. When set, responses from any other issuer are refused.                                            |
| `saml.idpCertFingerprint` | string \| null             | SHA-256 fingerprint of the stored IdP signing certificate. Compare it with the IdP console.                            |
| `saml.idpCertExpiresAt`   | string (date-time) \| null | When the IdP certificate expires. Sign-in stops working after this date until it's replaced.                           |
| `saml.spEntityId`         | string (URL)               | This app's entity ID (audience). Give it to the IdP.                                                                   |
| `saml.acsUrl`             | string (URL)               | Assertion consumer service URL (HTTP-POST). Give it to the IdP.                                                        |
| `saml.metadataUrl`        | string (URL)               | SP metadata to import into the IdP instead of typing the two URLs above.                                               |
| `createdAt`               | string (date-time)         | When the connection was added.                                                                                         |
| `updatedAt`               | string (date-time)         | When it last changed.                                                                                                  |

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
      "id": "a874dbb7-1680-401a-8073-2f14f8bc283b",
      "name": "Okta",
      "protocol": "oidc",
      "enabled": true,
      "enforced": false,
      "domains": ["acme.com"],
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

| Field          | Type     | Required       | Rules                                                                | Description                                                                                                 |
| -------------- | -------- | -------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `protocol`     | string   | Yes            | `oidc` or `saml`                                                     | Which protocol the IdP uses.                                                                                |
| `name`         | string   | Yes            | 1–100 characters                                                     | Label for admins.                                                                                           |
| `domains`      | string[] | No             | Up to 50 domains like `example.com`; lower-cased, duplicates removed | Email domains that sign in through this connection. Default `[]` (then only sign-in by workspace finds it). |
| `enabled`      | boolean  | No             | Default `true`                                                       | See the [connection object](#connection-object).                                                            |
| `enforced`     | boolean  | No             | Default `false`                                                      | Turn off password sign-in for non-admins.                                                                   |
| `issuer`       | string   | OIDC only, yes | `https://` URL                                                       | The IdP's issuer URL.                                                                                       |
| `clientId`     | string   | OIDC only, yes | 1–500 characters                                                     | Client ID.                                                                                                  |
| `clientSecret` | string   | OIDC only, yes | 1–4000 characters                                                    | Client secret. Stored encrypted (AES-256-GCM); never returned.                                              |
| `entryPoint`   | string   | SAML only, yes | `https://` URL                                                       | The IdP's single sign-on URL.                                                                               |
| `idpIssuer`    | string   | SAML only, no  | 1–1000 characters                                                    | The IdP's entity ID. Recommended.                                                                           |
| `idpCert`      | string   | SAML only, yes | An X.509 certificate, PEM or bare base64                             | The IdP's signing certificate.                                                                              |

### Response: 201 Created

The new [connection](#connection-object).

```json
{
  "id": "a874dbb7-1680-401a-8073-2f14f8bc283b",
  "name": "Okta",
  "protocol": "oidc",
  "enabled": true,
  "enforced": false,
  "domains": ["acme.com"],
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
```

The issuer and certificate aren't contacted when you save. Test the connection by signing in with it.

### Errors

| Status | `code`        | When                                                         | Example `cause`                                                                                     |
| ------ | ------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| 400    | `bad_request` | Invalid fields, a non-https URL or an unreadable certificate | `The request was not valid (idpCert: must be the IdP’s X.509 signing certificate (PEM)).`           |
| 403    | `forbidden`   | The caller isn't an admin                                    | `Your role (developer) cannot invite users or change roles.`                                        |
| 409    | `conflict`    | A domain already belongs to another connection or workspace  | `One of these email domains is already used for single sign-on by another connection or workspace.` |

## Change a connection

`PATCH /v1/sso-connections/{id}` changes only the fields you send. `domains`, when sent, replaces the whole list. Send `clientSecret` or `idpCert` to rotate them.

### Request

```http
PATCH /v1/sso-connections/a874dbb7-1680-401a-8073-2f14f8bc283b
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
  "id": "a874dbb7-1680-401a-8073-2f14f8bc283b",
  "name": "Okta",
  "protocol": "oidc",
  "enabled": true,
  "enforced": true,
  "domains": ["acme.com"],
  "oidc": {
    "issuer": "https://acme.okta.com/oauth2/default",
    "clientId": "0oa1b2c3d4e5f6g7h8i9",
    "hasClientSecret": true,
    "redirectUri": "http://localhost:3000/v1/auth/sso/oidc/callback"
  },
  "saml": null,
  "createdAt": "2026-12-12T09:12:20.918Z",
  "updatedAt": "2026-12-12T09:12:37.337Z"
}
```

### Errors

| Status | `code`        | When                                             | Example `cause`                                                                                     |
| ------ | ------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| 400    | `bad_request` | A field of the other protocol, or invalid values | `entryPoint cannot be set on an OIDC connection.`                                                   |
| 403    | `forbidden`   | The caller isn't an admin                        | `Your role (developer) cannot invite users or change roles.`                                        |
| 404    | `not_found`   | No such connection in the caller's workspace     | `The SSO connection was not found.`                                                                 |
| 409    | `conflict`    | A domain already belongs elsewhere               | `One of these email domains is already used for single sign-on by another connection or workspace.` |

## Remove a connection

`DELETE /v1/sso-connections/{id}` removes the connection and its domains, and cancels SSO sign-ins in progress through it. Existing sessions stay valid; use [forced sign-out](/api/users#sign-a-user-out-everywhere) to end them.

Before removing the last connection, make sure users have another way in: SSO-only users have no password.

### Request

```http
DELETE /v1/sso-connections/a874dbb7-1680-401a-8073-2f14f8bc283b
Cookie: sfdh_session=…
```

### Response: 204 No Content

No body.

### Errors

| Status | `code`      | When                                         |
| ------ | ----------- | -------------------------------------------- |
| 403    | `forbidden` | The caller isn't an admin                    |
| 404    | `not_found` | No such connection in the caller's workspace |
