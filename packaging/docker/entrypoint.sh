#!/bin/sh
# Process 1 of the container: `golem serve` runs the daemon and the serve listener, and stops both on
# SIGTERM. It listens on GOLEM_LISTEN, which defaults to 0.0.0.0:$GOLEM_PORT.
set -eu

GOLEM_LISTEN="${GOLEM_LISTEN:-0.0.0.0:${GOLEM_PORT:-8080}}"
export GOLEM_LISTEN
exec golem serve
