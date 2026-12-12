# Deploying to a VPS

Staging runs on one Hostinger VPS (KVM 1: 1 vCPU, 4 GB RAM) with Docker Compose. CI builds the images, pushes them to GitHub Container Registry, and deploys to the server over SSH on every merge to `main`.

```
Internet ──► Caddy :443 (HTTPS, Let's Encrypt)
               ├── /api/*  ──► api:3000   (prefix stripped)
               └── /*      ──► web:8080   (static SPA)
             worker ──► Redis, Postgres, S3 (SeaweedFS)   (no public ports)
```

| File                      | Purpose                                      |
| ------------------------- | -------------------------------------------- |
| `docker-compose.prod.yml` | The stack, with memory limits sized for 4 GB |
| `Caddyfile`               | HTTPS and routing                            |
| `.env.example`            | Server settings and secrets template         |
| `scripts/deploy.sh`       | Pulls an image tag and restarts the stack    |
| `scripts/backup-db.sh`    | Nightly Postgres dump, 14 days kept          |

## One-time server setup

Run these on a fresh Ubuntu 24.04 VPS as root (Hostinger panel → VPS → Operating system).

### 1. DNS

Add an **A record** for `staging.felizen.com` pointing at the VPS's IPv4 address. Caddy can't get a certificate until this resolves.

### 2. Deploy user, firewall and swap

```bash
adduser --disabled-password --gecos "" deploy
mkdir -p /home/deploy/.ssh && chmod 700 /home/deploy/.ssh

ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443 && ufw --force enable

# 4 GB swap so worker memory spikes slow down instead of crashing
fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
sysctl vm.swappiness=10 && echo 'vm.swappiness=10' > /etc/sysctl.d/99-swappiness.conf
```

Docker publishes ports past `ufw`. That's why only Caddy publishes ports in the Compose file.

### 3. Docker

```bash
curl -fsSL https://get.docker.com | sh
usermod -aG docker deploy
mkdir -p /opt/sfdh && chown deploy:deploy /opt/sfdh
```

### 4. Settings file

```bash
su - deploy
cd /opt/sfdh
# copy deploy/.env.example from the repo into /opt/sfdh/.env, then fill it in:
nano .env
chmod 600 .env
```

Generate each password with `openssl rand -hex 32`. Use hex: the passwords go into database URLs, so they must not contain characters such as `@`, `/` or `:`.

### 5. SSH key for GitHub Actions

On your own machine, create a key used only for deploys:

```bash
ssh-keygen -t ed25519 -f sfdh-deploy -C "github-actions-deploy" -N ""
```

- Put the contents of `sfdh-deploy.pub` into `/home/deploy/.ssh/authorized_keys` on the server (`chmod 600` it).
- Get the server's host key for pinning: `ssh-keyscan -t ed25519 <vps-ip>`.

### 6. GitHub settings

In the repo: **Settings → Environments → New environment → `staging`**, then add:

| Kind               | Name                      | Value                                     |
| ------------------ | ------------------------- | ----------------------------------------- |
| Environment secret | `STAGING_SSH_KEY`         | Contents of the private key `sfdh-deploy` |
| Environment secret | `STAGING_SSH_KNOWN_HOSTS` | Output of `ssh-keyscan` above             |

And under **Settings → Secrets and variables → Actions → Variables** (repository level):

| Variable         | Value                 |
| ---------------- | --------------------- |
| `STAGING_HOST`   | VPS IP address        |
| `STAGING_USER`   | `deploy`              |
| `STAGING_DOMAIN` | `staging.felizen.com` |

The deploy job stays skipped until `STAGING_HOST` is set. Then delete the private key from your machine, or keep it in a password manager.

### 7. Nightly database backup

As `deploy`, run `crontab -e` and add:

```
15 2 * * * /opt/sfdh/backup-db.sh >> /opt/sfdh/backups/backup.log 2>&1
```

Dumps stay on the same disk, so copy `/opt/sfdh/backups` somewhere else as well.

## Deploying

Merging to `main` deploys automatically: CI → images tagged with the commit SHA → `deploy.sh` on the server. `deploy.sh` runs database migrations (the `migrate` service) before starting the new api and worker. The migrate step also creates or updates the app's `sfdh_api` role.

To load the demo tenants and users (staging only), run this on the server. `SEED_USER_PASSWORD` gives demo users that have no password yet a password for email sign-in:

```bash
docker compose -f docker-compose.prod.yml run --rm -e SEED_USER_PASSWORD='<at least 12 characters>' \
  migrate node node_modules/@sfdh/db/dist/cli.js seed
```

To deploy or roll back by hand, on the server:

```bash
cd /opt/sfdh
echo <github-token-with-read:packages> | docker login ghcr.io -u <github-user> --password-stdin
IMAGE_TAG=<commit-sha> ./deploy.sh
```

## Operating

```bash
cd /opt/sfdh
docker compose -f docker-compose.prod.yml ps          # status and health
docker compose -f docker-compose.prod.yml logs -f api # follow a service's logs
docker stats --no-stream                              # memory per container
```

## Limits of this setup

Fine for staging and early pilots, not for production at scale:

- **One server.** If it goes down, everything is down. There's no failover.
- **KVM 1 is tight.** Upgrade to KVM 2 (2 vCPU, 8 GB) before real customer orgs use it.
- **S3 storage on the same disk isn't truly write-once.** Before SFDH-602, move prod backups to an external bucket with Object Lock (for example Backblaze B2).
- **The token vault (SFDH-201)** still needs a decision: AWS KMS (recommended) or a local key.
