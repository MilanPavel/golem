#!/bin/sh
# Run as root so a new volume can be given to golem, then drop to the user "golem" and start it.
set -eu

chown golem:golem /data
exec setpriv --reuid=golem --regid=golem --init-groups golem-entrypoint
