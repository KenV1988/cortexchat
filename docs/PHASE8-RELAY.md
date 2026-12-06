# Phase 8A — the relay: local use, and preparation for Zone.ee or a VPS

Status (2026-12-06): **built and tested on this computer only. Nothing is
deployed.** No DNS record, Zone.ee setting, hosting package, VPS or
developer membership was changed or bought. This version of CortexChat
accepts only a relay address on loopback (`ws://127.0.0.1:<port>` or
`ws://[::1]:<port>`), so it cannot be pointed at a hosted relay yet.

The protocol is described in `docs/PHASE8-PROTOCOL.md` §6. This file
covers running the relay.

## What the relay is

`packages/remote/src/relay.ts`, started by `relayCli.ts`. It is a WebSocket
forwarder with two kinds of path:

- `/v1/host/<rendezvous>`: the PC connects here, outbound, and registers.
- `/v1/client/<rendezvous>`: a device connects here.

The relay pairs each device connection with the PC registered under the
same rendezvous id and forwards opaque frames both ways. It holds:

- no key;
- no account;
- no database;
- no plaintext: every frame is end-to-end encrypted between the device and
  the PC.

The rendezvous id is a hash of the PC's public key. It is not secret, and
knowing it grants nothing: the PC still requires a paired key for every
session.

What the relay can see and do, even when it behaves correctly:

- when a device connects, from which address, and for how long;
- frame sizes and timing;
- drop, delay or reorder frames. A dropped or reordered frame closes the
  session, because frames are numbered and authenticated.

What it cannot do:

- read content;
- forge a request;
- pair a device without the owner's approval and the matching six digits;
- impersonate the PC. Devices pin the PC's key.

All of this is covered by tests (`packages/remote/src/__tests__`).

**Browser clients are different** (§3 of the protocol document). If the
relay host also serves the web page (PWA), whoever controls that host can
change the page's code. That code can then read what the page decrypts.
End-to-end encryption does not remove this risk.

## Limits (enforced in code, `RELAY_LIMITS`)

| Limit | Value |
| --- | --- |
| Largest message | 66 KiB (one encrypted frame + routing header) |
| Registered PCs | 32 |
| Devices per PC | 16 |
| Connections in total | 256 |
| Messages per second per connection | 200 (burst 400) |
| New connections per minute per address | 120 |
| Unsent data per connection | 1 MiB; beyond it the connection is closed (code 1013) |
| Heartbeat | ping every 25 s; a connection that misses a pong is closed |

The PC sends stream data only within a 512 KiB window that the device
acknowledges (`SESSION_LIMITS.sessionWindowBytes`). This keeps a slow
device below the relay's buffer limit: the device is slowed down, not cut
off. A test checks that the window stays below the relay limit.

Logs are JSON lines. Each line contains:

- an event name;
- a short route label (the first 8 hex characters of a hash of the
  rendezvous id);
- connection numbers and close codes.

Logs never contain frame content, keys or tokens. A test inspects them.

## Local use (the only mode enabled in this version)

```powershell
pnpm --filter @cortexchat/remote build
pnpm --filter @cortexchat/remote relay
```

The relay listens on `127.0.0.1:8790` by default. Environment variables:

| Variable | Meaning |
| --- | --- |
| `CORTEXCHAT_RELAY_HOST` | `127.0.0.1` (default) or `::1`. Any other address is refused at start. |
| `CORTEXCHAT_RELAY_PORT` | Port, default `8790`. |
| `CORTEXCHAT_RELAY_HOST_TOKENS` | Optional. Comma-separated tokens of at least 32 characters. When set, a PC must send one of them (header `x-cortexchat-host-token`) to register. Only their SHA-256 hashes are kept in memory. |

On the PC:

1. Turn on Settings → Remote access. The relay address defaults to
   `ws://127.0.0.1:8790`.
2. If the relay uses host tokens, set `CORTEXCHAT_RELAY_HOST_TOKEN` in
   `.env` on the PC.
3. The PC's key comes from the desktop app, encrypted by Windows (DPAPI).
   A plain server reads it from `CORTEXCHAT_REMOTE_STATIC_KEY` (see
   `.env.example`). A temporary test profile can use
   `CORTEXCHAT_REMOTE_TEST_MODE=1`, which is ignored in production.

The relay never listens on a LAN address. The CortexChat backend and
Ollama stay on loopback; remote access opens no listening port on the PC.
The PC connects out to the relay.

## Preparation for Zone.ee (not done; for the owner's decision)

What `docs/PHASE8-HOSTING.md` found from public pages:

- WebSockets on Zone.ee need the **Pro** package (port forwarding and a
  dedicated IP).
- A persistent Node.js process runs as a **PM2 application**.

Before anything is deployed, these must be confirmed with Zone.ee:

1. the package in use;
2. whether port forwarding can target a process listening on `127.0.0.1`.
   The relay refuses to bind elsewhere; if Zone.ee requires a public bind,
   a TLS proxy in front is needed instead;
3. the WebSocket idle timeout. The relay pings every 25 s;
4. PM2 restart behaviour.

A sketch of the PM2 configuration. It is not used anywhere, and the paths
are placeholders:

```js
// ecosystem.config.js — example only
module.exports = {
  apps: [{
    name: 'cortexchat-relay',
    script: 'packages/remote/dist/relayCli.js',
    env: {
      NODE_ENV: 'production',
      CORTEXCHAT_RELAY_HOST: '127.0.0.1',
      CORTEXCHAT_RELAY_PORT: '8790',
      // Set on the server only, never committed:
      // CORTEXCHAT_RELAY_HOST_TOKENS: '<64 random characters>',
    },
    max_memory_restart: '200M',
  }],
};
```

TLS (`wss://`) is terminated by the host in front of the relay, for example
Apache's `mod_proxy_wstunnel` on Zone.ee. Example only; Zone.ee's actual
mechanism is not verified:

```apache
# example only — not applied
ProxyPass        /v1/ ws://127.0.0.1:8790/v1/
ProxyPassReverse /v1/ ws://127.0.0.1:8790/v1/
```

TLS adds nothing to the content's protection, which is already end to end.
It hides the paths and makes the connection look like ordinary HTTPS.

## Preparation for a VPS (not bought)

1. A small Linux VPS.
2. The relay runs as a systemd service under its own user, bound to
   `127.0.0.1:8790`.
3. A TLS reverse proxy (Caddy or nginx) listens on 443 and forwards `/v1/`
   to it.
4. Only 22 (SSH, keys only) and 443 are open in the firewall.

```ini
# /etc/systemd/system/cortexchat-relay.service — example only
[Service]
User=cortexchat-relay
Environment=NODE_ENV=production CORTEXCHAT_RELAY_HOST=127.0.0.1 CORTEXCHAT_RELAY_PORT=8790
EnvironmentFile=/etc/cortexchat-relay.env
ExecStart=/usr/bin/node /opt/cortexchat/packages/remote/dist/relayCli.js
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
```

```caddy
# Caddyfile — example only
relay.example.invalid {
  reverse_proxy /v1/* 127.0.0.1:8790
}
```

## Must be done before any public relay

- Allow `wss://` relay addresses in the PC settings, with certificate
  checking left on. Today only loopback `ws://` is accepted.
- Make the per-address connection limit see the real client address behind
  the proxy. Trust `X-Forwarded-For` only from the proxy's own address.
  Today a proxied relay would see every client as the proxy.
- Have the protocol and the relay reviewed by someone other than their
  author.
- Have the owner decide on the hosting package or VPS, and on its cost.
- Production device authentication (WebAuthn or a native-app key
  attestation), kept separate from the local test mode.
- Decide whether a PWA is served at all, and from where (§3 of the protocol
  document).
