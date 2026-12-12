#!/usr/bin/env bash
# GridWise against your own Confluent Cloud account, on your laptop or on a server you can ssh to.
#
#   ./gridwise.sh up        check prerequisites, create/find the Confluent resources, build and start the app
#   ./gridwise.sh down      stop the app and pause its Flink statements (no CFU charges while it is down)
#   ./gridwise.sh status    what is running, and the Confluent Cloud resources
#   ./gridwise.sh logs      follow the app's log
#   ./gridwise.sh destroy   stop the app and delete the GridWise environment in Confluent Cloud (asks first)
#
# Prerequisites: Docker (running), Confluent CLI logged in (confluent login --save), python3, and ANTHROPIC_API_KEY
# in your shell (or in .env). Startup stops at the first step that fails and says why.
#
# On a server: GRIDWISE_HOST=<ssh host> runs the container there (Docker via sudo, code in ~/gridwise, published on
# 127.0.0.1 only). GRIDWISE_DOMAIN=<name> also adds a Caddy site for it, with HTTPS. The Confluent CLI stays on
# this machine.   GRIDWISE_HOST=myserver GRIDWISE_DOMAIN=gridwisedemo.example.com ./gridwise.sh up
set -euo pipefail

cd "$(dirname "$0")"
NAME=gridwise
IMAGE=gridwise:local
PORT="${GRIDWISE_PORT:-8088}"
STATE=.gridwise/cloud.env
HOST="${GRIDWISE_HOST:-}"
DOMAIN="${GRIDWISE_DOMAIN:-}"
RDIR=gridwise                       # on the host, relative to the ssh user's home
SITE=/etc/caddy/sites/gridwise.caddy

red() { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
bold() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { red "✗ $1"; [ -n "${2:-}" ] && echo "  → $2"; exit 1; }
ok() { echo "  ✓ $*"; }

# run a command on the host (in ~/gridwise), quoting each argument
on_host() { ssh -o BatchMode=yes "$HOST" "mkdir -p $RDIR && cd $RDIR && $(printf '%q ' "$@")"; }
dk() { if [ -n "$HOST" ]; then on_host sudo docker "$@"; else docker "$@"; fi; }
running() { [ "$(dk inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null || true)" = "true" ]; }
where() {
  if [ -n "$DOMAIN" ]; then echo "https://$DOMAIN"
  elif [ -n "$HOST" ]; then echo "http://127.0.0.1:$PORT on $HOST"
  else echo "http://localhost:$PORT"; fi
}

check_prereqs() {
  bold "Prerequisites"
  if [ -n "$HOST" ]; then
    ssh -o BatchMode=yes -o ConnectTimeout=15 "$HOST" true 2>/dev/null || die "Cannot ssh to $HOST." "Check: ssh $HOST"
    ssh -o BatchMode=yes "$HOST" 'sudo -n docker info' >/dev/null 2>&1 || die "Docker on $HOST is not usable with sudo." \
      "Install Docker there, and allow passwordless sudo for this user."
    ok "Docker $(dk version --format '{{.Server.Version}}') on $HOST"
    command -v rsync >/dev/null || die "rsync is not installed here." "Install rsync."
  else
    command -v docker >/dev/null || die "Docker is not installed." "Install Docker Desktop: https://docs.docker.com/get-docker/"
    docker info >/dev/null 2>&1 || die "Docker is not running." "Start Docker Desktop and try again."
    ok "Docker $(docker version --format '{{.Server.Version}}')"
  fi

  command -v confluent >/dev/null || die "The Confluent CLI is not installed." \
    "Install it: brew install confluentinc/tap/cli  (or https://docs.confluent.io/confluent-cli/current/install.html)"
  confluent organization describe >/dev/null 2>&1 || die "The Confluent CLI is not logged in (or the session expired)." \
    "Run: confluent login --save"
  ok "Confluent CLI logged in"

  command -v python3 >/dev/null || die "python3 is not installed." "Install Python 3.9 or later."
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || die "python3 is older than 3.9." "Install Python 3.9 or later."
  ok "python3 $(python3 -c 'import platform; print(platform.python_version())')"

  if [ -z "${ANTHROPIC_API_KEY:-}" ] && [ -f .env ]; then
    ANTHROPIC_API_KEY="$(grep -E '^ANTHROPIC_API_KEY=' .env | tail -1 | cut -d= -f2- | tr -d '"'"'"' ' || true)"
  fi
  [ -n "${ANTHROPIC_API_KEY:-}" ] || die "ANTHROPIC_API_KEY is not set." \
    "export ANTHROPIC_API_KEY=... (create one at https://console.anthropic.com/settings/keys)"
  export ANTHROPIC_API_KEY
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 -H @- https://api.anthropic.com/v1/models <<EOF || true
x-api-key: ${ANTHROPIC_API_KEY}
anthropic-version: 2023-06-01
EOF
)"
  case "$code" in
    200) ok "Anthropic API key works" ;;
    401|403) die "The Anthropic API key was rejected (HTTP $code)." "Check ANTHROPIC_API_KEY." ;;
    000) die "Could not reach api.anthropic.com." "Check your internet connection or proxy." ;;
    *) die "Unexpected answer from api.anthropic.com (HTTP $code)." "Try again in a minute." ;;
  esac

  if [ -n "$HOST" ]; then
    if ssh -o BatchMode=yes "$HOST" "ss -ltnH 'sport = :$PORT' | grep -q ."; then
      die "Port $PORT is already in use on $HOST." "Pick another port: GRIDWISE_PORT=8090"
    fi
    ok "port $PORT is free on $HOST"
  elif lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    die "Port $PORT is already in use." "Stop what uses it, or pick another port: GRIDWISE_PORT=8090 ./gridwise.sh up"
  else
    ok "port $PORT is free"
  fi
}

# copy the code and the env files to the host (secrets go over stdin into owner-only files)
sync_to_host() {
  bold "Copying GridWise to $HOST:~/$RDIR"
  ssh -o BatchMode=yes "$HOST" "mkdir -p $RDIR/.gridwise && chmod 700 $RDIR/.gridwise"
  rsync -az --delete --exclude .git --exclude .venv --exclude .gridwise --exclude runtime --exclude .env \
    --exclude node_modules --exclude 'frontend/dist' --exclude __pycache__ --exclude '*.pyc' --exclude .DS_Store \
    --exclude .claude ./ "$HOST:$RDIR/" || die "Copying the code to $HOST failed."
  ssh -o BatchMode=yes "$HOST" "umask 077; cat > $RDIR/$STATE" <"$STATE" || die "Copying the settings to $HOST failed."
  printf 'ANTHROPIC_API_KEY=%s\n' "$ANTHROPIC_API_KEY" |
    ssh -o BatchMode=yes "$HOST" "umask 077; cat > $RDIR/.gridwise/app.env" || die "Copying the API key to $HOST failed."
  ok "code and settings on $HOST"
}

# one Caddy site file for GridWise; validated before the reload, removed again if it breaks the config
publish_site() {
  [ -n "$HOST" ] && [ -n "$DOMAIN" ] || return 0
  bold "HTTPS site https://$DOMAIN (Caddy on $HOST)"
  printf '%s {\n\treverse_proxy 127.0.0.1:%s\n}\n' "$DOMAIN" "$PORT" |
    ssh -o BatchMode=yes "$HOST" "cat > /tmp/gridwise.caddy && sudo -n install -m 644 /tmp/gridwise.caddy $SITE && rm /tmp/gridwise.caddy" ||
    die "Writing $SITE on $HOST failed."
  if ! ssh -o BatchMode=yes "$HOST" "sudo -n caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1"; then
    ssh -o BatchMode=yes "$HOST" "sudo -n rm -f $SITE"
    die "Caddy rejected the GridWise site, so it was removed again (the other sites are untouched)."
  fi
  ssh -o BatchMode=yes "$HOST" "sudo -n systemctl reload caddy" || die "Reloading Caddy on $HOST failed."
  ok "Caddy serves https://$DOMAIN (the certificate is fetched on the first visit)"
}

up() {
  if running; then
    green "GridWise is already running at $(where)  (./gridwise.sh down to stop it)"
    exit 0
  fi
  dk rm -f "$NAME" >/dev/null 2>&1 || true
  check_prereqs
  mkdir -p .gridwise

  bold ""
  python3 deploy/provision.py up || die "Creating the Confluent Cloud resources failed (see above)."
  [ -n "$HOST" ] && sync_to_host

  bold "Building the image (the first build takes a few minutes)"
  if ! dk build -t "$IMAGE" . >.gridwise/build.log 2>&1; then
    tail -25 .gridwise/build.log | sed 's/^/  /'
    die "The Docker build failed (full log: .gridwise/build.log)."
  fi
  ok "image $IMAGE"

  bold "Topics, schemas and seed data"
  dk run --rm --env-file "$STATE" "$IMAGE" bootstrap || die "Creating the topics or seeding failed (see above)."

  bold "Tableflow"
  python3 deploy/provision.py tableflow || die "Turning on Tableflow failed (see above)."

  bold "Starting GridWise (tunnel, app, Flink jobs, Lightning Tables: a few minutes on the first run)"
  if [ -n "$HOST" ]; then
    # published on 127.0.0.1 only (Caddy is the way in); restarts with the host
    dk run -d --name "$NAME" -p "127.0.0.1:$PORT:8088" --env-file "$STATE" --env-file .gridwise/app.env \
      -e HOST_PORT="$PORT" -e PUBLIC_URL="$( [ -n "$DOMAIN" ] && echo "https://$DOMAIN" )" \
      --restart unless-stopped --stop-timeout 120 "$IMAGE" serve >/dev/null || die "docker run failed."
  else
    docker run -d --name "$NAME" -p "$PORT:8088" --env-file "$STATE" -e ANTHROPIC_API_KEY -e HOST_PORT="$PORT" \
      --stop-timeout 120 "$IMAGE" serve >/dev/null || die "docker run failed."
  fi
  # show the log until the app says READY, or the container stops
  shown=0; ready=0
  while :; do
    out="$(dk logs "$NAME" 2>&1 || true)"
    total="$(printf '%s\n' "$out" | wc -l | tr -d ' ')"
    [ "$total" -gt "$shown" ] && printf '%s\n' "$out" | tail -n +"$((shown + 1))" | sed 's/^/  /'
    shown="$total"
    grep -q "READY  GridWise" <<<"$out" && { ready=1; break; }
    running || break
    sleep 2
  done
  # (not `docker logs | grep -q`: grep exits at the first match, and pipefail then fails on a long log)
  if [ "$ready" = 1 ] && running; then
    publish_site
    echo
    green "GridWise is running at $(where)"
    echo "  ./gridwise.sh logs     follow the log"
    echo "  ./gridwise.sh down     stop it (pauses the Flink jobs, so they stop using CFUs)"
    echo "  ./gridwise.sh destroy  delete everything it created in Confluent Cloud"
  else
    dk rm -f "$NAME" >/dev/null 2>&1 || true
    die "GridWise did not start (the reason is in the log above)." "Fix it and run ./gridwise.sh up again; finished steps are reused."
  fi
}

down() {
  if dk inspect "$NAME" >/dev/null 2>&1; then
    bold "Stopping GridWise${HOST:+ on $HOST} (pausing its Flink statements first)"
    dk stop -t 120 "$NAME" >/dev/null || true
    dk logs --tail 40 "$NAME" 2>&1 | grep -E "stopp|could not" | sed 's/^/  /' || true
    dk rm "$NAME" >/dev/null 2>&1 || true
    ok "stopped"
  else
    echo "GridWise is not running${HOST:+ on $HOST}."
  fi
}

status() {
  if running; then green "GridWise is running at $(where)"; else echo "GridWise is not running${HOST:+ on $HOST}."; fi
  command -v confluent >/dev/null && python3 deploy/provision.py status || true
}

case "${1:-up}" in
  up) up ;;
  down|stop) down ;;
  status) status ;;
  logs) dk logs -f "$NAME" ;;
  destroy) down; python3 deploy/provision.py destroy ;;
  *) sed -n '2,15p' "$0"; exit 2 ;;
esac
