#!/usr/bin/env bash
# Runs a separate copy of the app for demos. It has its own containers, ports and database, so
# nothing here touches the data of a normal `docker compose up`.
set -euo pipefail
cd "$(dirname "$0")/../.."

export WEB_PORT="${DEMO_WEB_PORT:-8090}"
export API_PORT="${DEMO_API_PORT:-3090}"
export POSTGRES_PORT="${DEMO_POSTGRES_PORT:-5490}"

compose() {
  docker compose -p "${DEMO_PROJECT:-document-review-demo}" --project-directory . \
    -f docker-compose.yml -f scripts/demo/compose.yml "$@"
}
slow() { compose -f scripts/demo/compose.slow.yml "$@"; }

ready() {
  echo
  echo "App:       http://localhost:$WEB_PORT"
  echo "Dashboard: http://localhost:$WEB_PORT/dev"
}

case "${1:-}" in
  start)
    compose up -d --build --remove-orphans
    ready
    ;;
  fresh)
    echo "Deleting the DEMO database only, then starting again."
    slow down -v --remove-orphans
    compose up -d --build
    ready
    ;;
  slow)
    slow up -d --no-deps slow-llm
    slow up -d --no-deps --force-recreate worker
    echo "The worker now uses the SLOW STAND-IN (20 seconds, finds nothing)."
    ;;
  real)
    compose up -d --no-deps --force-recreate worker
    slow rm -sf slow-llm
    echo "The worker now uses the real model from your .env."
    ;;
  break)
    echo "1. Flushing Redis..."
    compose exec -T redis redis-cli FLUSHALL
    echo "2. Restarting every service..."
    compose restart
    echo "Done. Watch the dashboard: the work should come back and finish."
    ;;
  stop)
    slow down --remove-orphans
    echo "Stopped. Demo data is kept."
    ;;
  *)
    echo "Usage: scripts/demo/demo.sh start | fresh | slow | real | break | stop"
    exit 1
    ;;
esac
