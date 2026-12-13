---
title: Run your own relay
description: Host the relay that connects your Mac and your phone, in one container, and point golem at it.
---

# Run your own relay

The relay is a small service that passes encrypted messages between your Mac and your paired phones. It sees who talks to whom, when, and how much, never what. Golem has a default relay; you can run your own instead. The design is [ADR-051](../adr/051-relay-and-pairing.md).

It is one container, and it keeps nothing on disk.

## Build and run it

The relay imports one file of the gateway, so the build context is the repository root:

```sh
docker build -f packages/relay/Dockerfile -t golem-relay .
docker run --rm -p 8080:8080 -e RELAY_HOST=relay.example.com golem-relay
```

`RELAY_HOST` is required. It is the host name your clients connect to, and it is part of every signature, so it must match the name in `[relay] url` below. Check that the relay is up:

```sh
curl http://localhost:8080/healthz
```

It answers `{"ok":true,"rooms":0,"sockets":0}`. The image runs as a non-root user and listens on port 8080.

To keep the settings in a file, use `--env-file relay.env` with one `NAME=value` per line.

## Settings

All settings are environment variables. Only `RELAY_HOST` is needed; the rest have defaults.

| Variable | Meaning | Default |
|---|---|---|
| `RELAY_HOST` | The host name clients connect to. Required | none |
| `BIND` | Where to listen. Plain WebSocket | `0.0.0.0:8080` |
| `TRUST_PROXY` | `1` reads the client address from the first `X-Forwarded-For` entry, only behind a proxy that replaces that header. `fly` reads `Fly-Client-IP`, only on Fly.io | off |
| `AUTH_TIMEOUT_S`, `IDLE_S`, `QUEUE_TTL_S` | Seconds to answer the challenge, to stay idle, to hold a message for an absent side | 5, 60, 60 |
| `QUEUE_MAX_FRAMES`, `QUEUE_MAX_BYTES` | Queue size per recipient | 64, 524288 |
| `MAX_DEVICES`, `MAX_SOCKETS_PER_DEVICE` | Phones per Mac, sockets per phone | 16, 2 |
| `IP_PER_MINUTE`, `IP_OPEN` | New and open unauthenticated connections per IP address | 10, 20 |
| `FRAMES_PER_SECOND`, `FRAME_BURST`, `BYTES_PER_SECOND` | Rate limits per socket | 100, 200, 1048576 |
| `MAX_SOCKETS` | Sockets in all | 10000 |

## Large files

A phone sends a file as 256 KiB chunks. Each chunk is base64 text of about 350 KB, cut into relay frames of 30 000 bytes, so the largest frame on the wire is about 30 KB against the 32 KiB cap. The default limits are 1 MiB a second per socket, so a 20 MB file takes about 26 seconds up (the base64 text is 27 MB) and about 40 seconds down, because the Mac side keeps to 700 KiB a second. A client that sends faster than the limit is closed with code 4429, and a frame over 32 KiB with 4413. A raised `BYTES_PER_SECOND` (and `FRAMES_PER_SECOND`, `FRAME_BURST`) makes uploads faster for your own phones. The daemon keeps an unfinished upload for 10 minutes by its id, not by the connection, so a client that loses the link can reconnect and send the chunk again that had no answer.

## Pictures and files from the iPhone

In a chat on the iPhone, the **+** at the left of the message field opens three choices: **Take a photo**, **Photo library** and **Choose a file**. What you pick shows as a tile above the field with its name, its size and a progress bar. The **✕** takes it out again. A message holds up to 10 pictures and files, as in the web app.

- A picture is made smaller on the phone first: its longest side is at most 1568 pixels, and it is saved again as a JPEG (quality 0.85), or as a PNG when it was a PNG of 1 MB or less. A photo from the camera or library (HEIC) always becomes a JPEG. The place where the picture was taken is not sent. Other files go as they are.
- Each file goes to your Mac in 256 KiB chunks, paced to stay under the relay's rate. When the link drops, the phone waits for it and carries on where it was, for up to 5 drops of 30 seconds each, because the Mac keeps an unfinished upload for 10 minutes.
- A file that fails, because the Mac refuses it or the link is gone, shows the reason on its tile with **Retry**. The message can still be sent without it. A message with pictures or files is sent only while your Mac is reachable; it is not saved for later like a text.

## Put TLS in front

The relay speaks plain WebSocket, and golem and the phone app accept only `wss://`. Put something in front that ends TLS and forwards to port 8080: Caddy, Fly.io, or a Cloudflare Tunnel. Set `TRUST_PROXY=1` when the proxy replaces `X-Forwarded-For`, or `TRUST_PROXY=fly` on Fly.io, so the per-IP limits see the real client. A proxy that only adds to the header lets a client choose its own first entry.

A Caddyfile for a host you own:

```
relay.example.com {
    reverse_proxy localhost:8080
}
```

## Point golem at it

In `~/.golem/config.toml`:

```toml
[relay]
url = "wss://relay.example.com"
```

The host in the URL must equal `RELAY_HOST`. Then check the whole path from a checkout, with a made-up Mac and phone:

```sh
bun packages/relay/src/bun/smoke.ts wss://relay.example.com
```

## Pictures on the phone

A message that holds pictures or files shows them in the chat on the phone. A picture is a small tile that is fetched from your Mac only when it comes on screen, shrunk on the phone, and kept there, so each picture crosses the relay once. A picture over about 1 MB, such as one added by its path on the Mac, waits as a tile with its name and size until you tap it. A tap on a loaded tile opens the picture large, with progress while it is fetched, and a pinch zooms it. Any other file is a row with its kind, name and size. The phone keeps tiles in the system's cache folder, up to 40 MB; the system may clear it, and the pictures are fetched again.

## Push needs your own Apple team

A self-hosted relay serves the App Store app without push. Pairing, the live link, and answers all work while the app is open, and the app says plainly that push is not set up. Push works only if you build the app under your own Apple developer team and give the relay your own key: an Apple push key works only for the app of the team that owns it. Setting up push on the relay is not part of the container yet.

## Test with a phone

To try a relay on your laptop with your phone, without a domain, use a Cloudflare quick tunnel. It needs [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) and no account.

1. In one terminal, run `cloudflared tunnel --url http://localhost:8080`. It prints a URL like `https://something.trycloudflare.com`.
2. In another, from the repository root: `RELAY_HOST=something.trycloudflare.com just relay`. This listens on `127.0.0.1:8080`, where the tunnel points.
3. Set `[relay] url = "wss://something.trycloudflare.com"` in `config.toml` and pair the phone.

The name changes every time `cloudflared` starts, so this is for testing only.
