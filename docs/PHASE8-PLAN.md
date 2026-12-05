# Phase 8 — implementation plan (not started)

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
