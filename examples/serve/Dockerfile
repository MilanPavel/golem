# The image for a host with no folder to mount, such as Fly: golem's image with your app folder inside.
#
#   docker build -t my-golem examples/serve
#
# /app is read-only in practice: golem never writes there. /data is the volume.
FROM ghcr.io/milanpavel/golem:latest

COPY app /app

# A new volume on Fly belongs to root, and golem runs as the user "golem". This script gives the
# volume to that user, then starts golem as that user.
USER root
COPY --chmod=755 fly-entrypoint.sh /usr/local/bin/fly-entrypoint
ENTRYPOINT ["/usr/bin/tini", "--", "fly-entrypoint"]
