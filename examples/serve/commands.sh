#!/bin/sh
# The shell commands of the guide "Serve your agent" (docs/guide/serve.md), one region for each.
# The guide shows each region as it is. This file is not a script to run from top to bottom: a test
# checks that it parses and that the files and services it names exist.
set -eu

# region check
# Starts nothing and calls no model. Prints "ok" or one line for each problem, and exits 1 on a problem.
export ANTHROPIC_API_KEY=sk-ant-...
GOLEM_APP=./app golem serve check
# endregion check

# region check-image
# The same check with the image's own golem, without golem on this machine.
docker compose run --rm --entrypoint golem golem serve check
# endregion check-image

# region up
export ANTHROPIC_API_KEY=sk-ant-...
docker compose up -d
curl -sS http://127.0.0.1:8080/readyz
# endregion up

# region key
docker compose exec golem golem serve keys create --name my-app
# endregion key

# region keys
docker compose exec golem golem serve keys list
docker compose exec golem golem serve keys revoke my-app
# endregion keys

# region models
curl -sS http://127.0.0.1:8080/v1/models -H "Authorization: Bearer $KEY"
# endregion models

# region usage
curl -sS "http://127.0.0.1:8080/v1/usage?user=u_demo" -H "Authorization: Bearer $KEY"
# endregion usage

# region deliveries
curl -sS "http://127.0.0.1:8080/v1/webhooks/deliveries?status=failed" -H "Authorization: Bearer $KEY"
# endregion deliveries

# region webhook-secret
# A signing secret: whsec_ and base64. Keep it in your shell or your secret store, not in config.toml.
export GOLEM_SECRET_WEBHOOK_APP="whsec_$(openssl rand -base64 32)"
# endregion webhook-secret

# region logs
docker compose logs -f golem
# endregion logs

# region metrics
curl -sS http://127.0.0.1:8080/metrics -H "Authorization: Bearer $KEY"
# endregion metrics

# region update
docker compose pull golem
docker compose up -d golem
# endregion update

# region fly
fly launch --no-deploy --copy-config --name my-golem --region ams
fly volumes create golem_data --size 1 --region ams
fly secrets set ANTHROPIC_API_KEY=sk-ant-...
fly deploy
fly ssh console --user golem -C "env GOLEM_RUN=/run/golem /opt/golem/bin/golem serve keys create --name my-app"
# endregion fly
