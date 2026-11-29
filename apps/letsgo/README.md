# letsgo

A job-search app built on golem. The agent reads every job ad overnight; you read the few that matter; nothing is sent without you. It is the reference application for `golem serve`.

## Run

```sh
just letsgo        # build the page, serve it on http://127.0.0.1:4747
just letsgo-dev    # Vite dev server, /api proxied to the Bun server (start `just letsgo` first)
```

Data lives in one SQLite file, `$LETSGO_DATA` (default `~/.letsgo/letsgo.db`). Numbered migrations run at start. `LETSGO_PORT` changes the port.

## Layout

- `server/`: the Bun server (`Bun.serve`, `bun:sqlite`) with the JSON API under `/api`.
- `web/`: the React page (paper theme).
- `golem/`: becomes `/app` of a served golem (agents, workflows).

## The three steps

1. Tell letsgo who you are: a CV, a home place, how far you will go.
2. Each night golem reads the feeds and scores what is in your scope.
3. Each morning you read the few matches, review what golem prepared, and send it yourself.

This is the skeleton: the shell, the data, and six empty screens.
