#!/bin/sh
# Start a run of the example workflow against golem serve, follow it, and read its output.
#
#   docker compose up -d                       # in this folder: golem on the private network
#   docker compose exec golem golem serve keys create --name demo     # prints a key once
#   KEY=gk_app_... GOLEM=http://127.0.0.1:8080 ./run.sh
#
# compose.yaml publishes no port. To call golem from your shell, add `ports: ["127.0.0.1:8080:8080"]`
# to the golem service, or run this script from a container on the same network.
set -eu

GOLEM="${GOLEM:-http://127.0.0.1:8080}"
: "${KEY:?set KEY to a key from 'golem serve keys create'}"
USER_ID="${USER_ID:-u_demo}"

# 1. Start. The Idempotency-Key makes a retry of this call start the same run, not another.
START=$(curl -sS -i "$GOLEM/v1/workflows/count_words/runs" \
  -H "Authorization: Bearer $KEY" \
  -H "Idempotency-Key: demo-$(date +%s)" \
  -H "Content-Type: application/json" \
  -d "{\"input\": {\"text\": \"one two three four\"}, \"user\": \"$USER_ID\"}")
printf '%s\n' "$START" | sed -n '1p;/^[Ll]ocation:/p'
RUN=$(printf '%s\n' "$START" | sed -n 's/^[Ll]ocation: *//p' | tr -d '\r')

# 2. Follow it. -N keeps curl from buffering; the stream ends after the run's last event.
#    After a dropped connection, add -H "Last-Event-ID: <the last id you saw>".
curl -sS -N "$GOLEM$RUN/events?user=$USER_ID" -H "Authorization: Bearer $KEY"

# 3. Read the run and its output.
curl -sS "$GOLEM$RUN?user=$USER_ID" -H "Authorization: Bearer $KEY"
echo
