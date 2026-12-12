#!/usr/bin/env bash
# Pull the images for IMAGE_TAG and restart the stack. Run on the server from /opt/sfdh.
# Usage: IMAGE_TAG=<commit-sha> ./deploy.sh
set -euo pipefail
cd "$(dirname "$0")"

: "${IMAGE_TAG:?IMAGE_TAG is required (the commit SHA to deploy)}"

# Persist the tag so a reboot or manual `docker compose up` runs the same version.
if grep -q '^IMAGE_TAG=' .env; then
  sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=${IMAGE_TAG}/" .env
else
  echo "IMAGE_TAG=${IMAGE_TAG}" >> .env
fi

compose="docker compose -f docker-compose.prod.yml"
$compose pull
$compose --profile tools pull migrate
# Migrate before the new api and worker start, so they never run against an older schema.
$compose up -d --wait postgres
$compose run --rm migrate
$compose up -d --remove-orphans --wait --wait-timeout 180
docker image prune -f >/dev/null
echo "Deployed ${IMAGE_TAG}"
