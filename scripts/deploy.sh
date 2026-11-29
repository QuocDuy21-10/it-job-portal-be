#!/bin/sh
# Pull the image named in .env.production and (re)start the stack, waiting for healthchecks.
# Override the tag for one run: IMAGE_TAG=1.2.3 ./scripts/deploy.sh
set -eu
cd "$(dirname "$0")/.."
COMPOSE="docker compose -f docker-compose.prod.yml --env-file .env.production"
$COMPOSE pull
$COMPOSE up -d --remove-orphans --wait --wait-timeout 180
docker image prune -f
# prune -f leaves tagged versions, each about 900 MB: keep the three newest and the one running.
current=$(docker inspect -f '{{.Config.Image}}' "$($COMPOSE ps -q backend)")
docker image ls "${current%:*}" --format '{{.Repository}}:{{.Tag}}' |
  grep -E ':[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | head -n -3 | grep -vxF "$current" |
  xargs -r docker image rm || echo "Could not remove some old images" >&2
$COMPOSE ps
