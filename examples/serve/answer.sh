#!/bin/sh
# Start a run that asks, read the question, and answer it. Needs, in app/config.toml:
#
#     [serve]
#     ask = "app"
#
# (the example app has it). Without it ([serve] ask = "deny", the default) golem answers the review
# "reject" at once and the run finishes without ever being input-required.
#
#   KEY=gk_app_... GOLEM=http://127.0.0.1:8080 ./answer.sh
set -eu

GOLEM="${GOLEM:-http://127.0.0.1:8080}"
: "${KEY:?set KEY to a key from 'golem serve keys create'}"
USER_ID="${USER_ID:-u_demo}"

# region ask
# 1. Start the run. It stops at the review.
LOCATION=$(curl -sS -i "$GOLEM/v1/workflows/review_reply/runs" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d "{\"input\": {\"name\": \"Ana\"}, \"user\": \"$USER_ID\"}" | sed -n 's/^[Ll]ocation: *//p' | tr -d '\r')
sleep 1

# 2. The run is input-required, and interrupts[] holds the question: id, title, ask, draft.
curl -sS "$GOLEM$LOCATION?user=$USER_ID" -H "Authorization: Bearer $KEY"
echo
# endregion ask

# region answer
# 3. Answer it: approve, reject, or edit with your own text. Every open interrupt goes in one call.
curl -sS "$GOLEM$LOCATION/resume?user=$USER_ID" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"answers": [{"id": "review:reply", "verdict": "edit", "text": "Hello Ana, your refund arrives on Friday."}]}'
echo
# endregion answer

# 4. The run goes on and finishes.
sleep 1
curl -sS "$GOLEM$LOCATION?user=$USER_ID" -H "Authorization: Bearer $KEY"
echo
