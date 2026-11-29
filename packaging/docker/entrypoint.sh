#!/bin/sh
# Start the daemon and the web gateway, and stay in the foreground until either one stops.
# This file is the stand-in for `golem serve` (#2028): once that exists, the body is
#   exec golem serve
set -u

daemon=/opt/golem/libexec/golem-daemon/golem-daemon

"$daemon" serve &
daemon_pid=$!

# The gateway reaches the daemon through the socket, so wait for it.
for _ in $(seq 1 100); do
  [ -S "${GOLEM_RUN:-/run/golem}/golem.sock" ] && break
  kill -0 "$daemon_pid" 2>/dev/null || break
  sleep 0.2
done

golem web serve --port "${GOLEM_PORT:-8080}" &
web_pid=$!

stop() {
  kill -TERM "$daemon_pid" "$web_pid" 2>/dev/null
}
trap 'stop' TERM INT

# Leaves the loop when the first of the two stops, then takes the other down with it.
while kill -0 "$daemon_pid" 2>/dev/null && kill -0 "$web_pid" 2>/dev/null; do
  sleep 1 &
  wait $! 2>/dev/null
done
stop
wait "$daemon_pid" 2>/dev/null
code=$?
wait "$web_pid" 2>/dev/null
exit "$code"
