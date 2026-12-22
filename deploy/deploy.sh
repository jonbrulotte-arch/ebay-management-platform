#!/usr/bin/env bash
# Deploy the eBay Management Platform on this server with Docker Compose. Run it as the user that
# owns the checkout (jsadmin), from anywhere:
#
#   ./deploy/deploy.sh                  install or update: checks, backup, pull, build, start, verify
#   ./deploy/deploy.sh check            run the checks only and change nothing
#   ./deploy/deploy.sh status           containers, health, deployed version, recent backups
#   ./deploy/deploy.sh backup           take a manual database backup now
#   ./deploy/deploy.sh logs [service]   follow the logs (web, worker, migrate, postgres)
#   ./deploy/deploy.sh rollback         go back to the version that ran before the last deploy
#
# Options for a deploy:
#   --branch NAME   deploy this branch (default: the branch checked out now)
#   --no-pull       deploy the code as it is on disk, without fetching from GitHub
#   --no-backup     skip the database backup taken before updating
#   --relay         also redeploy the Cloudflare relay Worker
#   --no-relay      never redeploy it (by default it is redeployed when apps/relay changed)
#   --no-prune      don't remove dangling Docker images before building (done by default)
#   --prune         also remove them after a good deploy
#   --yes           don't ask for confirmation (for rollback)
#
# Nothing secret is printed. Each run is logged to deploy/logs/.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$PWD
COMPOSE_FILE=deploy/docker-compose.yml
ENV_FILE=deploy/.env
ENV_EXAMPLE=deploy/.env.example
STATE_FILE=deploy/.deploy-state
LOCK_FILE=deploy/.deploy.lock
LOG_DIR=deploy/logs
PROJECT=ebay-platform
IMAGE=ebay-platform
PORT=8022
HEALTH_URL="http://127.0.0.1:${PORT}/api/health"
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-240}

# ---------------------------------------------------------------- arguments

COMMAND=deploy
BRANCH=''
PULL=1
BACKUP=1
RELAY=auto
PRUNE=0
PRUNE_BEFORE=1
YES=0
LOG_SERVICE=''

usage() { sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    deploy | check | status | backup | rollback) COMMAND=$1 ;;
    logs)
      COMMAND=logs
      if [ -n "${2:-}" ] && [ "${2#-}" = "$2" ]; then
        LOG_SERVICE=$2
        shift
      fi
      ;;
    --branch)
      [ -n "${2:-}" ] || { echo "--branch needs a branch name" >&2; exit 2; }
      BRANCH=$2
      shift
      ;;
    --branch=*) BRANCH=${1#--branch=} ;;
    --no-pull) PULL=0 ;;
    --no-backup) BACKUP=0 ;;
    --relay) RELAY=yes ;;
    --no-relay) RELAY=no ;;
    --prune) PRUNE=1 ;;
    --no-prune) PRUNE_BEFORE=0 ;;
    --yes | -y) YES=1 ;;
    -h | --help | help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1 (see ./deploy/deploy.sh --help)" >&2
      exit 2
      ;;
  esac
  shift
done

# ---------------------------------------------------------------- output helpers

if [ -t 1 ]; then
  BOLD=$'\e[1m' RED=$'\e[31m' GREEN=$'\e[32m' YELLOW=$'\e[33m' BLUE=$'\e[34m' RESET=$'\e[0m'
else
  BOLD='' RED='' GREEN='' YELLOW='' BLUE='' RESET=''
fi
step() { printf '\n%s==> %s%s\n' "$BOLD$BLUE" "$*" "$RESET"; }
ok() { printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '  %s!%s %s\n' "$YELLOW" "$RESET" "$*"; WARNINGS=$((WARNINGS + 1)); }
fail() { printf '  %s✗ %s%s\n' "$RED" "$*" "$RESET" >&2; exit 1; }
info() { printf '    %s\n' "$*"; }
WARNINGS=0

emp() { docker compose -p "$PROJECT" -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }

# Values in deploy/.env, read without sourcing it (so nothing in it runs or reaches this shell).
env_value() {
  [ -f "$ENV_FILE" ] || return 0
  local v
  v=$(grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2-) || true
  v=${v%$'\r'}
  v=${v#\"}
  v=${v%\"}
  v=${v#\'}
  v=${v%\'}
  printf '%s' "$v"
}
set_env_value() {
  # The value goes through a file, never the command line, so it doesn't show in `ps`.
  local key=$1 value=$2 tmp
  tmp=$(mktemp "$ROOT/deploy/.env.XXXXXX")
  chmod 600 "$tmp"
  KEY=$key VALUE=$value awk '
    BEGIN { k = ENVIRON["KEY"]; v = ENVIRON["VALUE"]; done = 0 }
    index($0, k "=") == 1 { if (!done) { print k "=" v; done = 1 }; next }
    { print }
    END { if (!done) print k "=" v }
  ' "$ENV_FILE" >"$tmp"
  mv "$tmp" "$ENV_FILE"
}

state_value() { [ -f "$STATE_FILE" ] && grep -E "^$1=" "$STATE_FILE" | tail -n1 | cut -d= -f2- || true; }
write_state() {
  {
    echo "# Written by deploy/deploy.sh. Used by ./deploy/deploy.sh rollback."
    echo "DEPLOYED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "STATUS=$1"
    echo "BRANCH=$2"
    echo "COMMIT=$3"
    echo "PREVIOUS_COMMIT=$4"
    echo "PREVIOUS_IMAGE=$5"
    echo "BACKUP_ID=$6"
  } >"$STATE_FILE"
}
set_state_status() { [ -f "$STATE_FILE" ] && sed -i "s/^STATUS=.*/STATUS=$1/" "$STATE_FILE"; }

volume_exists() { docker volume inspect "${PROJECT}_$1" >/dev/null 2>&1; }
running() { grep -qx "$1" <<<"$(emp ps --status running --services 2>/dev/null)"; }
image_id() { docker image inspect -f '{{.Id}}' "$1" 2>/dev/null || true; }

start_log() {
  mkdir -p "$LOG_DIR"
  chmod 700 "$LOG_DIR"
  LOG_FILE="$LOG_DIR/$COMMAND-$(date +%Y%m%d-%H%M%S).log"
  exec > >(tee -a "$LOG_FILE") 2>&1
  echo "Log: $ROOT/$LOG_FILE"
  # Keep the 30 newest logs.
  find "$LOG_DIR" -name '*.log' -type f | sort -r | tail -n +31 | xargs -r rm -f
}

lock() {
  exec 9>"$LOCK_FILE"
  flock -n 9 || fail "Another deploy is running (lock: $LOCK_FILE)."
}

# ---------------------------------------------------------------- checks

check_tools() {
  step "Checking this server"
  local missing=()
  for t in docker git curl openssl awk flock; do
    command -v "$t" >/dev/null || missing+=("$t")
  done
  [ ${#missing[@]} -eq 0 ] || fail "Missing: ${missing[*]}. See docs/DEPLOY.md §1."
  [ "$(id -u)" -ne 0 ] || warn "Running as root. Run as jsadmin so file owners stay right."
  docker info >/dev/null 2>&1 ||
    fail "Can't talk to Docker. Is it running, and is $(id -un) in the docker group? (sudo usermod -aG docker $(id -un), then log in again)"
  docker compose version >/dev/null 2>&1 || fail "The Docker Compose plugin is missing (docs/DEPLOY.md §1)."
  ok "Docker $(docker version -f '{{.Server.Version}}' 2>/dev/null), $(docker compose version --short 2>/dev/null | sed 's/^/Compose /')"

  # Old builds' images pile up (each deploy leaves the one before untagged): clear them before
  # measuring free space. Tagged images, the rollback image included, are kept.
  if [ "$COMMAND" = deploy ] && [ $PRUNE_BEFORE = 1 ]; then
    local reclaimed
    reclaimed=$(docker image prune -f 2>/dev/null | sed -nE 's/^Total reclaimed space: //p')
    ok "Removed unused images (freed ${reclaimed:-0B}; $IMAGE:previous is kept for rollback)"
  fi

  local avail_gb
  avail_gb=$(df -Pk "$ROOT" | awk 'NR==2 {print int($4/1048576)}')
  if [ "$avail_gb" -lt 3 ]; then
    fail "Only ${avail_gb} GB free on this disk; a build needs about 3 GB. Try: docker image prune"
  elif [ "$avail_gb" -lt 8 ]; then
    warn "Only ${avail_gb} GB free on this disk."
  else
    ok "${avail_gb} GB free"
  fi

  command -v ss >/dev/null || { warn "ss isn't installed, so ports weren't checked (apt install iproute2)."; return; }
  local port_user
  port_user=$(ss -ltnpH "sport = :$PORT" 2>/dev/null | grep -v docker-proxy || true)
  if [ -n "$port_user" ] && ! running web; then
    fail "Port $PORT is in use by something else: $port_user"
  fi
}

check_env() {
  step "Checking deploy/.env"
  local first_install=1
  volume_exists pgdata && first_install=0

  if [ ! -f "$ENV_FILE" ]; then
    [ "$COMMAND" = deploy ] || fail "$ENV_FILE doesn't exist yet. Run ./deploy/deploy.sh to create it."
    cp "$ENV_EXAMPLE" "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    ok "Created $ENV_FILE from the example"
  fi
  if [ "$(stat -c %a "$ENV_FILE")" != 600 ]; then
    chmod 600 "$ENV_FILE"
    ok "Set $ENV_FILE to be readable by $(id -un) only"
  fi

  # Settings added to the example since this .env was made.
  local key added=()
  while IFS= read -r key; do
    grep -qE "^$key=" "$ENV_FILE" || added+=("$key")
  done < <(grep -oE '^[A-Z][A-Z0-9_]*=' "$ENV_EXAMPLE" | tr -d =)
  if [ ${#added[@]} -gt 0 ]; then
    if [ "$COMMAND" = deploy ]; then
      { echo; echo "# Added by deploy.sh $(date +%Y-%m-%d) (see deploy/.env.example)"; } >>"$ENV_FILE"
      for key in "${added[@]}"; do
        grep -E "^$key=" "$ENV_EXAMPLE" | head -n1 >>"$ENV_FILE"
      done
      ok "Added new settings from the example: ${added[*]}"
    else
      warn "Missing settings (a deploy adds them): ${added[*]}"
    fi
  fi

  # Secrets: generated only when it's safe to.
  if [ -z "$(env_value POSTGRES_PASSWORD)" ]; then
    [ $first_install = 1 ] ||
      fail "POSTGRES_PASSWORD is empty but the database already exists. Put the original password back (password manager)."
    [ "$COMMAND" = deploy ] || fail "POSTGRES_PASSWORD is empty (a deploy generates it)."
    set_env_value POSTGRES_PASSWORD "$(openssl rand -hex 24)"
    ok "Generated POSTGRES_PASSWORD"
  fi
  if [ -z "$(env_value TOKEN_ENCRYPTION_KEY)" ]; then
    [ $first_install = 1 ] ||
      fail "TOKEN_ENCRYPTION_KEY is empty but the platform already has data. Put the original key back: without it the eBay connection and every backup are unreadable."
    [ "$COMMAND" = deploy ] || fail "TOKEN_ENCRYPTION_KEY is empty (a deploy generates it)."
    set_env_value TOKEN_ENCRYPTION_KEY "$(openssl rand -base64 32)"
    ok "Generated TOKEN_ENCRYPTION_KEY"
  fi
  local generated_relay=0
  for key in EBAY_DELETION_VERIFICATION_TOKEN EBAY_RELAY_TOKEN; do
    if [ -z "$(env_value "$key")" ] && [ "$COMMAND" = deploy ]; then
      set_env_value "$key" "$(openssl rand -hex 32)"
      ok "Generated $key"
      generated_relay=1
    fi
  done
  [ $generated_relay = 0 ] ||
    warn "New relay tokens: upload them with ./deploy/relay.sh secrets (docs/DEPLOY.md §5)."
  if [ $first_install = 1 ] && [ "$COMMAND" = deploy ]; then
    warn "First install: save deploy/.env in your password manager now (above all POSTGRES_PASSWORD and TOKEN_ENCRYPTION_KEY)."
  fi

  local key_len
  key_len=$(env_value TOKEN_ENCRYPTION_KEY | base64 -d 2>/dev/null | wc -c || true)
  [ "$key_len" = 32 ] || warn "TOKEN_ENCRYPTION_KEY doesn't look like 32 random bytes in base64 (openssl rand -base64 32)."

  local url
  url=$(env_value APP_BASE_URL)
  [ -n "$url" ] || fail "APP_BASE_URL is empty in $ENV_FILE (e.g. http://10.0.10.106:8022)."
  ok "Required settings are present (values not shown)"

  # What isn't set up yet: the platform starts without these, but the feature won't work.
  local group missing
  for group in \
    "eBay connection:EBAY_CLIENT_ID EBAY_CLIENT_SECRET EBAY_RU_NAME" \
    "eBay relay Worker:EBAY_RELAY_URL" \
    "Salsify:SALSIFY_ORG_ID SALSIFY_API_TOKEN" \
    "Email (payout report, invitations):MS_GRAPH_TENANT_ID MS_GRAPH_CLIENT_ID MS_GRAPH_CLIENT_SECRET MAIL_FROM" \
    "Inventory database:MANGO_DB_HOST"; do
    missing=''
    for key in ${group#*:}; do
      [ -n "$(env_value "$key")" ] || missing="$missing $key"
    done
    if [ -n "$missing" ]; then
      warn "${group%%:*} not set up yet (empty:$missing)"
    fi
  done

  # The inventory database is reached through an SSH tunnel on this server (docs/SETUP.md §2).
  local mhost mport
  mhost=$(env_value MANGO_DB_HOST)
  mport=$(env_value MANGO_DB_PORT)
  if [ "$mhost" = host.docker.internal ] && [ -n "$mport" ] && command -v ss >/dev/null; then
    if grep -qE '(172\.17\.0\.1|0\.0\.0\.0|\*|\[::\]):' <<<"$(ss -ltnH "sport = :$mport" 2>/dev/null)"; then
      ok "Inventory tunnel is listening on port $mport"
    else
      warn "Nothing listens on 172.17.0.1:$mport: start the inventory tunnel (systemctl status mango-db-tunnel)."
    fi
  fi
}

check_code() {
  step "Checking the code"
  git rev-parse --git-dir >/dev/null 2>&1 || fail "$ROOT is not a git checkout."
  # Every package needs its package.json copied in the Dockerfile, or the build can't install it.
  local d missing=()
  for d in apps/*/ packages/*/; do
    d=${d%/}
    [ -f "$d/package.json" ] || continue
    grep -qE "^COPY $d/package.json" Dockerfile || missing+=("$d")
  done
  [ ${#missing[@]} -eq 0 ] || fail "Dockerfile doesn't copy package.json for: ${missing[*]}"
  if ! git diff --quiet || ! git diff --cached --quiet; then
    if [ "$COMMAND" = deploy ] && [ $PULL = 1 ]; then
      git status --short --untracked-files=no
      fail "Files in the checkout were changed by hand (above). Undo them (git checkout -- <file>) or use --no-pull."
    fi
    warn "Files in the checkout were changed by hand: $(git diff --name-only | tr '\n' ' ')"
  fi
  ok "On $(git rev-parse --abbrev-ref HEAD) at $(git rev-parse --short HEAD): $(git log -1 --format=%s)"
}

# ---------------------------------------------------------------- deploy steps

update_code() {
  local branch=$1
  step "Getting $branch from GitHub"
  local tries=0
  until git fetch --prune origin "$branch"; do
    tries=$((tries + 1))
    [ $tries -lt 4 ] || fail "git fetch failed. Check the server's GitHub access (deploy key or token)."
    warn "git fetch failed; retrying in $((tries * 5))s"
    sleep $((tries * 5))
  done
  if [ "$(git rev-parse --abbrev-ref HEAD)" != "$branch" ]; then
    if git show-ref --verify --quiet "refs/heads/$branch"; then
      git checkout -q "$branch"
    else
      git checkout -q -b "$branch" --track "origin/$branch"
    fi
  fi
  if ! git merge --ff-only -q "origin/$branch"; then
    fail "The server's $branch has commits GitHub doesn't, so it can't be updated by fast-forward. Look at: git log origin/$branch..$branch"
  fi
  ok "Now at $(git rev-parse --short HEAD): $(git log -1 --format=%s)"
}

take_backup() {
  BACKUP_ID=''
  if ! volume_exists pgdata; then
    ok "First install: no database to back up yet"
    return
  fi
  if [ $BACKUP = 0 ]; then
    warn "Skipping the backup before updating (--no-backup)"
    return
  fi
  step "Backing up the database before updating"
  if ! running worker; then
    warn "The worker isn't running, so no backup was taken. Last nightly backup: Admin → Backups."
    return
  fi
  local out
  if ! out=$(emp exec -T worker node_modules/.bin/tsx src/backup.ts create 2>&1); then
    echo "$out" | tail -n 20
    fail "The backup failed, so nothing was changed. Fix it, or deploy with --no-backup."
  fi
  BACKUP_ID=$(echo "$out" | sed -nE 's/^Backup ([0-9]+):.*/\1/p' | tail -n1)
  ok "${out##*$'\n'}"
}

wait_healthy() {
  step "Waiting for the platform to start"
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) code
  local migrate_id
  migrate_id=$(emp ps -aq migrate 2>/dev/null | head -n1)
  if [ -n "$migrate_id" ]; then
    code=$(docker inspect -f '{{.State.ExitCode}}' "$migrate_id")
    if [ "$code" != 0 ]; then
      printf '%s\n' "  Database migrations failed (exit code $code); see the migrate lines below." >&2
      return 1
    fi
    ok "Database migrations applied"
  fi
  until curl -fsS --max-time 5 "$HEALTH_URL" >/dev/null 2>&1; do
    if [ $SECONDS -ge $deadline ]; then
      printf '%s\n' "  web didn't answer $HEALTH_URL within ${HEALTH_TIMEOUT}s." >&2
      return 1
    fi
    sleep 3
  done
  ok "web answers at $HEALTH_URL"
  sleep 5
  running worker || { echo "  The worker isn't running." >&2; return 1; }
  ok "worker is running"
  running postgres || return 1
  ok "postgres is running"
}

show_failure() {
  printf '\n%s%sThe deploy did not come up healthy.%s\n' "$BOLD" "$RED" "$RESET"
  emp ps -a || true
  for s in migrate web worker; do
    printf '\n%s--- last lines of %s ---%s\n' "$BOLD" "$s" "$RESET"
    emp logs --no-color --tail 40 "$s" 2>/dev/null || true
  done
  cat <<EOF

${BOLD}What now${RESET}
  - Read the errors above, and docs/DEPLOY.md → Troubleshooting.
  - To go back to the version that ran before: ./deploy/deploy.sh rollback
  - Full log: $ROOT/${LOG_FILE:-}
EOF
}

redeploy_relay() {
  local prev=$1
  local want=no
  case "$RELAY" in
    yes) want=yes ;;
    no) want=no ;;
    auto)
      if [ -n "$prev" ] && [ "$prev" != "$(git rev-parse HEAD)" ] &&
        ! git diff --quiet "$prev" HEAD -- apps/relay 2>/dev/null; then
        want=yes
      fi
      ;;
  esac
  [ $want = yes ] || return 0
  step "Redeploying the Cloudflare relay Worker (apps/relay changed)"
  if [ ! -f deploy/.env.cloudflare ]; then
    warn "deploy/.env.cloudflare is missing, so the relay wasn't redeployed (docs/DEPLOY.md §5)."
    return 0
  fi
  if ./deploy/relay.sh deploy; then
    ok "Relay Worker deployed"
  else
    warn "The relay deploy failed; the platform itself is fine. Retry: ./deploy/relay.sh deploy"
  fi
}

after_deploy_notes() {
  local users
  users=$(emp exec -T postgres psql -U emp -d emp -Atc 'select count(*) from app_user' 2>/dev/null | tr -d '[:space:]' || true)
  if [ "$users" = 0 ]; then
    step "Create the first Admin (one time)"
    info "No users exist yet. Run this with your own email and name. It prints a one-time link"
    info "(valid 7 days) where you choose your password:"
    echo
    echo "  docker compose -p $PROJECT -f $ROOT/$COMPOSE_FILE --env-file $ROOT/$ENV_FILE exec worker node_modules/.bin/tsx src/users.ts create-admin --email you@yourcompany.com --name \"Your Name\""
  fi
}

do_deploy() {
  lock
  start_log
  printf '%sDeploying the eBay Management Platform%s (%s)\n' "$BOLD" "$RESET" "$(date)"
  check_tools
  check_code
  check_env

  local branch prev_commit prev_image last_status running_ok=0
  branch=${BRANCH:-$(git rev-parse --abbrev-ref HEAD)}
  # After a rollback the checkout is detached: go forward on the branch deployed before.
  [ "$branch" != HEAD ] || branch=$(state_value BRANCH)
  [ -n "$branch" ] && [ "$branch" != HEAD ] || fail "The checkout isn't on a branch. Pass --branch main (or the branch to deploy)."

  # The rollback target is the last version that came up healthy. If the last deploy failed (or
  # was interrupted), what runs now isn't good, so its own rollback target is kept.
  last_status=$(state_value STATUS)
  if [ -f "$STATE_FILE" ] && [ "$last_status" != ok ]; then
    prev_commit=$(state_value PREVIOUS_COMMIT)
    prev_image=$(state_value PREVIOUS_IMAGE)
    warn "The last deploy didn't finish healthy; rollback will still go to ${prev_commit:0:7}."
  else
    prev_commit=$(state_value COMMIT)
    if [ -z "$prev_commit" ] && running web; then prev_commit=$(git rev-parse HEAD); fi
    prev_image=''
    running_ok=1
  fi

  take_backup

  if [ $PULL = 1 ]; then
    update_code "$branch"
  else
    step "Using the code on disk (--no-pull)"
    ok "At $(git rev-parse --short HEAD)"
  fi

  step "Building the image"
  if [ $running_ok = 1 ] && [ -n "$(image_id "$IMAGE:latest")" ]; then
    prev_image=$(image_id "$IMAGE:latest")
    docker tag "$IMAGE:latest" "$IMAGE:previous"
    ok "Kept the running image as $IMAGE:previous for rollback"
  fi
  # Built while the old version keeps running, so the platform is only down for the restart.
  emp build
  ok "Built $(git rev-parse --short HEAD)"

  step "Starting the new version (migrations run first)"
  write_state deploying "$branch" "$(git rev-parse HEAD)" "$prev_commit" "$prev_image" "${BACKUP_ID:-}"
  if ! emp up -d --remove-orphans || ! wait_healthy; then
    set_state_status failed
    show_failure
    exit 1
  fi
  set_state_status ok

  redeploy_relay "$prev_commit"

  if [ $PRUNE = 1 ]; then
    step "Removing unused images"
    docker image prune -f >/dev/null
    ok "Done (the rollback image $IMAGE:previous is kept)"
  fi

  after_deploy_notes

  step "Done"
  ok "Deployed $(git rev-parse --short HEAD) from $branch: $(git log -1 --format=%s)"
  [ -z "${BACKUP_ID:-}" ] || ok "Backup taken before the update: #$BACKUP_ID"
  if [ -n "$prev_commit" ] && [ "$prev_commit" != "$(git rev-parse HEAD)" ]; then
    info "Changes in this deploy:"
    git log --format='      %h %s' "$prev_commit..HEAD" 2>/dev/null | head -n 25 || true
  fi
  info "Open $(env_value APP_BASE_URL)"
  [ $WARNINGS = 0 ] || info "$WARNINGS warning(s) above (marked !)."
}

do_check() {
  check_tools
  check_code
  check_env
  step "Result"
  if [ $WARNINGS = 0 ]; then ok "All checks passed"; else info "$WARNINGS warning(s) (marked !)"; fi
}

do_status() {
  [ -f "$ENV_FILE" ] || fail "$ENV_FILE doesn't exist yet: the platform hasn't been deployed."
  step "Containers"
  emp ps -a
  step "Health"
  if curl -fsS --max-time 5 "$HEALTH_URL" >/dev/null 2>&1; then ok "web answers at $HEALTH_URL"; else warn "web doesn't answer at $HEALTH_URL"; fi
  step "Deployed version"
  if [ -f "$STATE_FILE" ]; then
    local c
    c=$(state_value COMMIT)
    ok "$(state_value BRANCH) at ${c:0:7} ($(git log -1 --format=%s "$c" 2>/dev/null || echo '?')), deployed $(state_value DEPLOYED_AT), result: $(state_value STATUS)"
    [ -z "$(state_value PREVIOUS_COMMIT)" ] || info "Rollback target: $(state_value PREVIOUS_COMMIT | cut -c1-7)"
  else
    info "No deploy recorded by this script yet. Checkout: $(git rev-parse --short HEAD)"
  fi
  if running worker; then
    step "Newest backups"
    emp exec -T worker node_modules/.bin/tsx src/backup.ts list 2>/dev/null | head -n 5 || true
  fi
  step "Disk"
  df -h "$ROOT" | tail -n1
  docker system df 2>/dev/null | sed -n '1,3p'
}

do_backup() {
  lock
  running worker || fail "The worker isn't running: start the platform first (./deploy/deploy.sh)."
  step "Backing up the database"
  emp exec -T worker node_modules/.bin/tsx src/backup.ts create
}

do_rollback() {
  lock
  start_log
  [ -f "$STATE_FILE" ] || fail "No deploy recorded by this script, so there's nothing to roll back to."
  local prev_commit prev_image backup_id
  prev_commit=$(state_value PREVIOUS_COMMIT)
  prev_image=$(state_value PREVIOUS_IMAGE)
  backup_id=$(state_value BACKUP_ID)
  [ -n "$prev_commit" ] && [ -n "$prev_image" ] ||
    fail "The last deploy was the first install, so there's no earlier version."
  [ "$(image_id "$IMAGE:previous")" = "$prev_image" ] ||
    fail "The earlier image ($IMAGE:previous) is gone, so it can't be restarted. Deploy the earlier commit instead: git checkout ${prev_commit:0:7} && ./deploy/deploy.sh --no-pull"

  step "Rolling back"
  info "From: $(git rev-parse --short HEAD) $(git log -1 --format=%s)"
  info "To:   ${prev_commit:0:7} $(git log -1 --format=%s "$prev_commit" 2>/dev/null || true)"
  info "The database is NOT changed. New tables from the newer version stay, and the older"
  info "version ignores them."
  if [ $YES = 0 ]; then
    [ -t 0 ] || fail "Pass --yes to roll back without a prompt."
    read -r -p "  Roll back now? [y/N] " answer
    [[ "$answer" =~ ^[Yy] ]] || fail "Cancelled."
  fi

  docker tag "$IMAGE:previous" "$IMAGE:latest"
  git checkout -q --detach "$prev_commit"
  if ! emp up -d --no-build --remove-orphans || ! wait_healthy; then
    show_failure
    exit 1
  fi
  local branch
  branch=$(state_value BRANCH)
  # Leave a state where another rollback does nothing, and a deploy goes forward again.
  write_state ok "$branch" "$prev_commit" '' '' ''
  step "Rolled back"
  ok "Running ${prev_commit:0:7} again"
  info "The checkout is now detached at that commit. To deploy forward again later:"
  info "  ./deploy/deploy.sh --branch $branch"
  if [ -n "$backup_id" ]; then
    info "If the newer version also changed data you need back, restore the backup taken"
    info "before it (this replaces ALL data; a pre-restore backup is taken first):"
    info "  docker compose -p $PROJECT -f $COMPOSE_FILE --env-file $ENV_FILE exec worker node_modules/.bin/tsx src/backup.ts restore --id $backup_id --yes"
  fi
}

case "$COMMAND" in
  deploy) do_deploy ;;
  check) do_check ;;
  status) do_status ;;
  backup) do_backup ;;
  logs)
    [ -f "$ENV_FILE" ] || fail "$ENV_FILE doesn't exist yet."
    # shellcheck disable=SC2086
    emp logs -f --tail 100 $LOG_SERVICE
    ;;
  rollback) do_rollback ;;
esac
