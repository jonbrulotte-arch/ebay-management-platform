#!/usr/bin/env bash
# Run wrangler for the Cloudflare relay Worker (apps/relay) inside a throwaway Node container, so the
# server only needs Docker. Usage (from anywhere):
#
#   ./deploy/relay.sh deploy        # build + deploy the Worker (creates its KV store on first run)
#   ./deploy/relay.sh secrets       # upload RELAY_PULL_TOKEN + EBAY_DELETION_VERIFICATION_TOKEN from deploy/.env
#   ./deploy/relay.sh tail          # live logs
#   ./deploy/relay.sh <any wrangler args>
#
# Cloudflare credentials come from deploy/.env.cloudflare (see deploy/.env.cloudflare.example). They are
# kept out of deploy/.env so they never reach the app containers.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -z "${1:-}" ] || [ "$1" = -h ] || [ "$1" = --help ]; then
  sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
fi

CF_ENV=deploy/.env.cloudflare
APP_ENV=deploy/.env
[ -f "$CF_ENV" ] || { echo "Missing $CF_ENV: cp deploy/.env.cloudflare.example $CF_ENV, then fill it in." >&2; exit 1; }
set -a
# shellcheck disable=SC1090
. "$CF_ENV"
set +a
: "${CLOUDFLARE_API_TOKEN:?CLOUDFLARE_API_TOKEN is empty in $CF_ENV}"
: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID is empty in $CF_ENV}"

run() {
  local tty=()
  if [ -t 0 ] && [ -t 1 ]; then tty=(-t); fi
  # RELAY_DOCKER_ARGS: optional extra `docker run` flags (e.g. a corporate proxy or CA bundle).
  # shellcheck disable=SC2086
  docker run --rm -i "${tty[@]}" ${RELAY_DOCKER_ARGS:-} \
    --user "$(id -u):$(id -g)" -e HOME=/tmp -e CI=1 -e WRANGLER_SEND_METRICS=false \
    -e CLOUDFLARE_API_TOKEN -e CLOUDFLARE_ACCOUNT_ID \
    -v "$PWD":/repo -w /repo node:22-bookworm-slim "$@"
}

if [ ! -x apps/relay/node_modules/.bin/wrangler ]; then
  echo "Installing wrangler (first run only)..." >&2
  run npx -y pnpm@10.28.0 install --frozen-lockfile --filter @emp/relay >&2
fi

wrangler() { run sh -c 'cd apps/relay && exec node_modules/.bin/wrangler "$@"' wrangler "$@"; }

env_value() { grep -E "^$1=" "$APP_ENV" | head -n1 | cut -d= -f2-; }

case "${1:-}" in
  secrets)
    [ -f "$APP_ENV" ] || { echo "Missing $APP_ENV" >&2; exit 1; }
    for pair in RELAY_PULL_TOKEN:EBAY_RELAY_TOKEN EBAY_DELETION_VERIFICATION_TOKEN:EBAY_DELETION_VERIFICATION_TOKEN; do
      name=${pair%%:*}
      src=${pair#*:}
      value=$(env_value "$src")
      [ -n "$value" ] || { echo "$src is empty in $APP_ENV" >&2; exit 1; }
      printf '%s' "$value" | wrangler secret put "$name"
    done
    ;;
  *)
    wrangler "$@"
    ;;
esac
