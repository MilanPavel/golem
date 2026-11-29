# golem in a container

`compose.yaml` runs the golem image next to a stub app on a private Docker network. No port is published to the host.

- `./app` is golem's definition (`config.toml`, `skills/`, `agents/`, `workflows/`), mounted read-only at `/app`. It has one workflow, `app/workflows/count_words.py`, that counts the words of a text and needs no model.
- The `golem-data` volume is `/data`, where golem keeps everything it writes.
- A provider key comes from your shell (`ANTHROPIC_API_KEY`), through the `api_key_env` of its provider.
- The `app` service is a stand-in: it asks golem's `/readyz` every ten seconds.

The image is built and smoke-tested in CI (`golem-image` in `.github/workflows/ci.yml`). It runs `golem serve`: the daemon and a listener on `0.0.0.0:8080` that answers `/healthz` and `/readyz` and stops cleanly on SIGTERM.

## Start a run over HTTP

`run.sh` starts a run of `count_words`, follows its events and reads the run, with `curl`:

```sh
docker compose up -d
docker compose exec golem golem serve keys create --name demo   # prints a key once
KEY=gk_app_... GOLEM=http://127.0.0.1:8080 ./run.sh
```

The compose file publishes no port, so add `ports: ["127.0.0.1:8080:8080"]` to the `golem` service to call it from your shell. The calls are described in [the Serve API](../../docs/api/serve.md). A stream that drops resumes with `Last-Event-ID`.
