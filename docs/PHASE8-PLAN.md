# Phase 8 — implementation plan

**Status 2026-12-06:** 8A-0 is built locally (`docs/PHASE8A0.md`, branch
`phase8/8a-0-confidentiality`). The protocol, pairing and remote-agent
design is in `docs/PHASE8-PROTOCOL.md`, which supersedes the "Recommended
connection technology" section below where they differ (handshake: Noise IK;
PWA is a lower-assurance client). Hosting checks and costs:
`docs/PHASE8-HOSTING.md`. Nothing is deployed.

Prepared 2026-12-05, after the 0.6.2 personal beta. **Nothing here is
implemented or deployed.** The rules of `CLAUDE.md` and `docs/SECURITY.md`
apply unchanged: local-first, no mandatory paid service, Ollama and the
CortexChat backend never reachable from the internet, no destructive action
without permission.

The owner has prepared `https://cortexchat.ainiki.ee` (Zone.ee subdomain,
certificate and HTTPS redirect configured). It is reused; nothing is placed
there until 8A's acceptance criteria are met.

## Requirements carried in from 0.6.2

1. **Project confidentiality** — a project marked confidential is read only
   by conversations inside it and by devices granted it. Today isolation is
   per conversation and a conversation with no project reads every project
   (`docs/MEMORY.md` → Projects). Must be enforced in one place, before any
   remote access.
2. **Remote-user authorization** — every remote request carries an
   authenticated device; what it may read and do is decided by the server
   from that device's grants, never by the client.
3. **No direct exposure** — the backend keeps binding to `127.0.0.1`;
   Ollama keeps listening on loopback only; no port is opened on the PC or
   the router.

## Architecture

```
 Phone / laptop (PWA or app)                cortexchat.ainiki.ee (Zone.ee)             Owner's Windows PC
 ┌─────────────────────────┐   HTTPS/WSS   ┌──────────────────────────┐   outbound WSS  ┌──────────────────────────────┐
 │ UI + device key (passkey│──────────────►│ Gateway: static PWA,      │◄────────────────│ Remote connector (desktop    │
 │ + key pair in keystore) │  end-to-end   │ sign-in, relay only;      │  opened by the  │ app) ──► 127.0.0.1 backend   │
 │ encrypts to the PC key  │  encrypted    │ cannot read the payload   │  PC, never in   │          ──► 127.0.0.1 Ollama│
 └─────────────────────────┘   payload     └──────────────────────────┘                 └──────────────────────────────┘
```

- **Remote connector** (new, in the desktop app, off by default): opens one
  outbound, authenticated WebSocket to the gateway and forwards requests to
  the local backend on loopback. Turning it off closes remote access at
  once. No inbound port, no change to the firewall, works behind NAT.
- **Gateway** (new, small Node service on the Zone.ee subdomain through its
  application proxy): serves the PWA files, authenticates devices, relays
  encrypted frames between device and PC, rate-limits, and keeps a
  metadata-only log (device, time, size; no content). It stores no
  conversation, memory or document. If Zone.ee hosting cannot run a
  long-lived Node process with WebSockets, the fallback is a small VPS
  under the owner's control; no third-party tunnel service is required.
- **End-to-end encryption** between device and PC (in addition to TLS):
  device and PC each hold a key pair (X25519 / Ed25519, libsodium); frames
  are sealed so that a compromised gateway sees only metadata.
- **Pairing**: a device is added only at the PC — the desktop app shows a
  one-time QR code (PC public key, gateway address, short-lived code); the
  device registers a passkey (WebAuthn) and its public key; the owner
  confirms the device name and its grants on the PC.
- **Authorization** (server side, in the backend): new `devices` table
  (id, name, public key, created, last seen, revoked, grants: projects,
  memory read/write, documents, uploads, agent level). One function decides
  access for every route, alongside `conversationMemoryState` and the
  document `scope` (`lib/server/documentTurn.ts`); recall, exact-value
  recall, search, listing APIs, exports and summaries all ask it.
  Confidential projects are invisible to devices without a grant.
- **Revocation**: from the PC (and from any device with the owner role
  after a fresh passkey check); takes effect on the next frame; the
  connector drops the device's sessions.
- **Agent tasks remotely**: off for remote devices by default. When granted,
  the permission engine is unchanged; an approval from a remote device
  needs a fresh passkey check, high-impact actions can be approved only at
  the PC in the first version.
- **Uploads**: chunked, encrypted end to end, size-limited at the gateway
  and again at the PC; typed by bytes and parsed in the worker as today.
- **Offline / local-only**: `isLocalOnly()` keeps hosted models off for
  remote requests too; Private offline mode turns the connector off.

## Parts and order

| Part | Scope | Depends on | Acceptance (all verified on real devices) |
| --- | --- | --- | --- |
| **8A-0** Project confidentiality and device model (local only) | `confidential` flag on projects; `devices` table (migration, additive); one access decision used by every route; tests for every read path | — | a confidential project's memories, documents, summaries and exact-value answers never reach a conversation outside it or a device without a grant (tests on each path, plus a benchmark of the decision function) |
| **8A** Secure remote access | connector, gateway, pairing, passkeys, E2E encryption, revocation, audit of remote access, kill switch | 8A-0 | no inbound port open (external scan); backend and Ollama unreachable from the internet; a revoked device fails on the next request; gateway compromise simulated: no readable content |
| **8B** PWA for Android and iPhone | installable web app served by the gateway; service worker caches the app shell only, no conversation data at rest by default; Estonian and English UI | 8A | installs on Android Chrome and iOS Safari; works over mobile data; nothing readable left on the phone after sign-out |
| **8C** Android app | Capacitor wrapper of the PWA; device key in Android Keystore; signed APK for direct download | 8B | installs from the downloaded APK; key never leaves the Keystore; same acceptance as 8B |
| **8D** iPhone app | Capacitor wrapper; Secure Enclave / Keychain; distribution needs a paid Apple Developer membership, so the PWA stays the free iPhone path | 8B, owner's decision on the membership | TestFlight install; same acceptance as 8B |
| **8E** Optional on-device inference | a small local model on the phone (llama.cpp or MLC through a native plugin) for offline use; its conversations stay on the device unless the user syncs them | 8C/8D | model download only after confirmation with the size; works in airplane mode; no silent fallback to the PC or a hosted model |

## Recommended connection technology

- **Transport:** one outbound WebSocket over TLS (WSS, port 443) from the
  desktop app to the gateway, kept alive with pings and reopened with
  backoff. Works behind home NAT and mobile carrier NAT with no router
  change. The device talks HTTPS/WSS to the same gateway.
- **Payload protection:** end-to-end encryption between device and PC with
  libsodium (`crypto_box` / X25519 for frames, Ed25519 signatures), a
  per-frame counter against replay; TLS is the outer layer only.
- **Sign-in:** passkeys (WebAuthn) for the device, bound to
  `cortexchat.ainiki.ee` as the relying party. No passwords for remote
  use.
- **Why not a VPN or a third-party tunnel:** a VPN (WireGuard, Tailscale)
  would put the phone on the home network and widen what it can reach;
  a hosted tunnel service (Cloudflare Tunnel, ngrok) would make a third
  party part of the path and decrypt TLS at its edge. Both stay possible
  later as an owner's choice, not a requirement.

## Windows host requirements

- Windows 11, the CortexChat desktop app running (the connector lives in
  it), Ollama installed locally; the PC must be awake for remote use —
  sleep pauses remote access, and the app never changes power settings on
  its own (an option can *suggest* "keep awake while remote access is on").
- Outbound HTTPS to `cortexchat.ainiki.ee` only. **No inbound firewall
  rule, no port forwarding, no change to Windows security settings.**
- Backend stays on `127.0.0.1`; Ollama stays on loopback
  (`OLLAMA_HOST` unchanged). The existing network-access option
  (`CORTEXCHAT_NETWORK_ACCESS`) is not used for remote access.
- The PC's private key is stored with DPAPI like the other secrets.

## Services and expected monthly cost

| Item | Needed for | Cost | Notes |
| --- | --- | --- | --- |
| Zone.ee subdomain `cortexchat.ainiki.ee` + certificate | 8A–8B | already paid by the owner | reused; no new subdomain |
| Gateway hosting | 8A | €0 extra if the current Zone.ee plan runs a persistent Node process with WebSockets; otherwise a small VPS, roughly €4–6 / month (to be priced when decided) | the gateway stores no content; DNS stays at Zone.ee |
| Android | 8C | €0 for a signed APK downloaded directly; Google Play is optional (one-time developer fee, about US$25) | |
| iPhone native app | 8D | Apple Developer Program about US$99 / year (≈ €8 / month) | optional; the PWA (8B) is the free iPhone path |
| AI models | all | €0 | the PC's local models; hosted models stay optional and off unless the owner adds a key |

**Expected monthly total:** €0 extra on the current Zone.ee plan if it can
host the gateway, about €4–6 with a VPS, plus about €8 only if the native
iPhone app is chosen. No mandatory subscription.

## Security acceptance criteria (all must pass before anything is deployed)

1. External port scan of the owner's public address: no new open port;
   Ollama (11434) and the backend port unreachable from the internet.
2. The gateway, given full access to its own disk and logs in a test,
   holds no readable conversation, memory, document or key material.
3. A device without a grant for a confidential project cannot obtain any
   of its memories, documents, summaries, exact-value answers, search hits
   or exports (tests on every read path, plus a live check).
4. A revoked device fails on its next request; a replayed frame is refused.
5. A pairing code is single-use, expires within minutes and is shown only on
   the PC.
6. Remote agent tasks are off by default; with a grant, a high-impact
   action cannot be approved from a phone; every approval is bound to the
   operation hash as today.
7. Turning the connector off (or Private offline mode) ends all remote
   sessions at once.
8. Sign-out leaves no readable conversation data on the phone (PWA cache
   holds the app shell only).
9. Logs and diagnostics contain no content, keys, names or paths.
10. `docs/SECURITY.md` updated with the threats below and what was tested.

## Implementation sequence

8A-0 (local only, no network) → 8A (connector + gateway on a test path of
the subdomain, owner's devices only) → security acceptance above → 8B PWA →
8C Android APK → 8D iPhone (if the membership is chosen) → 8E optional.
Each part is its own branch and review; nothing is deployed until the owner
authorizes that part.

## Threats to address in 8A (added to `docs/SECURITY.md` when built)

Stolen phone (passkey + device revocation), compromised gateway (E2E,
metadata-only logs), replay (nonces, per-frame counters), credential
stuffing (no passwords; passkeys only), prompt-injected content reaching a
remote approval (approvals bound to the operation hash, as today), denial of
service (gateway rate limits; the PC drops excess frames), leaked pairing
code (single use, minutes, shown only on the PC).

## Not decided yet (owner)

- Whether Zone.ee's hosting plan runs a persistent Node process with
  WebSockets (decides gateway on Zone.ee vs a small VPS).
- Whether to pay for Apple's developer membership (8D).
- Whether phones may keep an encrypted offline copy of selected
  conversations (8B/8E).
