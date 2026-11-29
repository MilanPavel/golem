# golem in a container

`compose.yaml` runs the golem image next to a stub app on a private Docker network. No port is published to the host.

- `./app` is golem's definition (`config.toml`, `skills/`, `agents/`), mounted read-only at `/app`.
- The `golem-data` volume is `/data`, where golem keeps everything it writes.
- A provider key comes from your shell (`ANTHROPIC_API_KEY`), through the `api_key_env` of its provider.
- The `app` service is a stand-in: it asks golem's `/healthz` every ten seconds.

The image is built and smoke-tested in CI (`golem-image` in `.github/workflows/ci.yml`). Today it starts the daemon and the web gateway; the gateway listens on `127.0.0.1` inside the container and accepts only that `Host`, so another container cannot reach it yet: the stub's check prints "golem is not up yet" until `golem serve` exists.
