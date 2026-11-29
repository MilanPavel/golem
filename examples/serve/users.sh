#!/bin/sh
# Export what golem holds about one user of your app, then delete it. Any key of the app may do both.
#
#   KEY=gk_app_... GOLEM=http://127.0.0.1:8080 ./users.sh u_demo
set -eu

GOLEM="${GOLEM:-http://127.0.0.1:8080}"
: "${KEY:?set KEY to a key from 'golem serve keys create'}"
USER_ID="${1:-u_demo}"

# region export
curl -sS "$GOLEM/v1/users/$USER_ID/export" -H "Authorization: Bearer $KEY" -o "$USER_ID.json"
# endregion export

# region delete
curl -sS -X DELETE "$GOLEM/v1/users/$USER_ID" -H "Authorization: Bearer $KEY"
# endregion delete
echo
