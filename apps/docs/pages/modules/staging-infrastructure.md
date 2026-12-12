# Staging infrastructure

Staging runs on one VPS with Docker Compose. Caddy terminates HTTPS and routes traffic, and CI deploys every merge to `main`.

**Feature area:** Platform · **Code:** `deploy/`, `docker-compose.yml` (local)

## Prerequisites

- A VPS with at least 1 vCPU and 4 GB RAM (Hostinger KVM 1 or larger), running Ubuntu with Docker installed.
- A DNS record for the site domain (`staging.felizen.com`) pointing at the server.
- GitHub environment `staging` with the SSH secrets, and repo variables `STAGING_HOST`, `STAGING_USER`, `STAGING_DOMAIN`.

The full server set-up is in `deploy/README.md`.

## How it works

### Services

| Service    | Image                      | Memory | Reachable from     | Purpose                                          |
| ---------- | -------------------------- | ------ | ------------------ | ------------------------------------------------ |
| `caddy`    | `caddy:2-alpine`           | 128 MB | Internet (80, 443) | HTTPS (Let's Encrypt), routing, security headers |
| `web`      | `ghcr.io/.../web:<sha>`    | 64 MB  | Caddy only         | The React app                                    |
| `docs`     | `ghcr.io/.../docs:<sha>`   | 32 MB  | Caddy only         | This documentation site                          |
| `api`      | `ghcr.io/.../api:<sha>`    | 384 MB | Caddy only         | HTTP API                                         |
| `worker`   | `ghcr.io/.../worker:<sha>` | 1 GB   | Internal network   | Job processors                                   |
| `migrate`  | same image as `api`        | 256 MB | Internal network   | One-off: migrations and the app's database role  |
| `postgres` | `postgres:16-alpine`       | 768 MB | Internal network   | Database                                         |
| `redis`    | `redis:7-alpine`           | 320 MB | Internal network   | Job queues (`noeviction`, append-only file)      |
| `s3`       | `chrislusf/seaweedfs`      | 256 MB | Internal network   | S3-compatible storage                            |

Only Caddy publishes ports. Postgres, Redis and S3 can't be reached from outside the server.

### Routing

| Public path     | Goes to     | Notes                                                |
| --------------- | ----------- | ---------------------------------------------------- |
| `/api/*`        | `api:3000`  | `/api` is stripped, so `/api/v1/me` reaches `/v1/me` |
| `/docs/*`       | `docs:8080` | Path kept; the site is built with base `/docs/`      |
| everything else | `web:8080`  | The React app                                        |

### Deploy flow

1. CI builds the images and pushes them to GHCR, tagged with the commit SHA.
2. CI copies `docker-compose.prod.yml`, `Caddyfile`, `deploy.sh` and `backup-db.sh` to `/opt/sfdh`.
3. `deploy.sh` pulls the images, starts Postgres, runs `migrate`, then starts the new containers and waits for them to be healthy.

### Backups

`backup-db.sh` writes a gzipped `pg_dump` to `/opt/sfdh/backups` and keeps 14 days. Run it nightly from cron. Copy the backups off the server too.

## Setup

Follow `deploy/README.md` once per server. Server settings live in `/opt/sfdh/.env`; every variable is listed in [Environment variables](/reference/environment#server-settings).

## Operating

```bash
cd /opt/sfdh
docker compose -f docker-compose.prod.yml ps          # status and health
docker compose -f docker-compose.prod.yml logs -f api # follow a service's logs
docker stats --no-stream                              # memory per container
```

For each deploy, follow the [Deployment runbook](/operations/deployment-runbook).

## Limitations

- One server, no failover.
- KVM 1 is tight on memory; move to KVM 2 before real customer orgs connect.
- S3 storage on the same disk isn't truly write-once. Prod backups need an external bucket with Object Lock (part of the Pre-deploy backup feature).
- Production on AWS (ECS Fargate, RDS, ElastiCache) is planned, not built.
