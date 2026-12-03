# The default relay

How `relay.heygolem.dev` runs on Fly.io: the one-time setup, deploys, and what to do when it is down. To host your own, see [Run your own relay](../guide/relay.md). The design is [ADR-051](../adr/051-relay-and-pairing.md).

It is one small machine in Amsterdam, described by `packages/relay/fly.toml`. There is **exactly one machine**, because rooms live in memory: with two, a Mac could be on one and its phone on the other.

## Set it up (once)

Run everything from the repository root.

1. Make an account on [fly.io](https://fly.io), with two-factor sign-in and a card. Set a spend alert. It sends mail and stops nothing: Pay As You Go has no cap.
2. Install the tool and create the app. If the name is taken, pick another and change `app` in `packages/relay/fly.toml`.

   ```sh
   brew install flyctl
   fly auth login
   fly apps create heygolem-relay
   ```
3. Deploy from the checkout. `--ignorefile` keeps the rest of the repository out of the upload.

   ```sh
   fly deploy . --config packages/relay/fly.toml \
     --dockerfile packages/relay/Dockerfile \
     --ignorefile packages/relay/Dockerfile.dockerignore \
     --ha=false
   fly status -a heygolem-relay     # one machine
   curl https://heygolem-relay.fly.dev/healthz
   ```
4. Ask for the certificate. `setup` prints the DNS records it needs.

   ```sh
   fly certs add relay.heygolem.dev -a heygolem-relay
   fly certs setup relay.heygolem.dev -a heygolem-relay
   ```
5. In Cloudflare, under heygolem.dev, **DNS > Records**, add the CNAME `relay` with the target from step 4. Set its proxy status to **DNS only**. Leave the other records alone: they serve the website.
6. Check the certificate, then the relay:

   ```sh
   fly certs check relay.heygolem.dev -a heygolem-relay
   bun packages/relay/src/bun/smoke.ts wss://relay.heygolem.dev
   ```
7. Check that a client cannot choose its own address. Fly's documentation does not say that its proxy replaces a `Fly-Client-IP` header sent by a client. This opens 12 connections in a row, each with another made-up address:

   ```sh
   for i in $(seq 1 12); do
     curl -s -m 2 --http1.1 -o /dev/null -H "Fly-Client-IP: 203.0.113.$i" \
       -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" \
       -H "Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==" https://relay.heygolem.dev/v1/mac
   done
   fly logs -a heygolem-relay --no-tail | grep limit
   ```

   Lines with `limit` mean the relay saw one address, as it should. No such line means the header can be faked: fix that before others use the relay.

## Let releases deploy it

A stable version tag pushes the image `ghcr.io/milanpavel/golem-relay` and then deploys it. Without the secret below, the release skips the deploy and says so.

1. Make a token for this app only, and put its end in your calendar:

   ```sh
   fly tokens create deploy -x 8760h -a heygolem-relay
   ```
2. Store the whole output, with `FlyV1`, as the **repository secret** `FLY_API_TOKEN` (**Settings > Secrets and variables > Actions**).
3. After the first release that pushes the image, open the package `golem-relay` on GitHub and set its visibility to **Public**. Fly and self-hosters pull it without logging in. Then re-run the `relay-deploy` job if it failed.

A deploy cuts every connection for a few seconds, and both sides connect again on their own. The last step of the job sends a frame through the deployed relay in both directions.

## Day to day

| You want to | Command |
|---|---|
| See its state | `fly status -a heygolem-relay` |
| Read its log | `fly logs -a heygolem-relay` |
| Go back to an older version | `fly deploy --config packages/relay/fly.toml --image ghcr.io/milanpavel/golem-relay:<version> --ha=false` |
| Make sure there is one machine | `fly scale count 1 -a heygolem-relay` |

Fly calls `/healthz` every 30 seconds. That check shows in `fly status`; it does not send an alert.

When the relay is down, golem on the Mac keeps working, and phones cannot reach it until the relay is back.
