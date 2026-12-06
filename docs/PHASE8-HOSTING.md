# Phase 8 — hosting feasibility, costs and mobile plans

Checked 2026-12-06. The checks were **read-only**:
- Zone.ee's public pages;
- a DNS lookup, the HTTPS response headers and the TLS certificate of the
  subdomain.

Nothing was uploaded, no endpoint was created, and DNS, Apache and the
hosting package were not changed. No login to the Zone.ee account was made,
so **the owner's actual package was not determined**.

## Zone.ee — what was verified

Observed on the subdomain:
- `cortexchat.ainiki.ee` resolves to 217.146.69.15, the same address as
  `ainiki.ee`.
- The server answers `Apache / ZoneOS`. The subdomain returns 403, so
  nothing is published there.
- The certificate is Let's Encrypt (YR1), CN `cortexchat.ainiki.ee`, valid
  from 2026-12-05 to 2027-03-05.

From Zone.ee's comparison page (zone.ee/et/veebimajutus/vordlus/,
modified 2026-07-23):

| | Starter | Business | Pro |
| --- | --- | --- | --- |
| Persistent memory for apps incl. Node.js | 512 MiB | 768 MiB | 1024 MiB |
| Parallel work units | 150 | 250 | 450 |
| Concurrent visitors (approx.) | ~100 | ~150 | ~250 |
| SSH | yes | yes | yes |
| Node.js | yes | yes | yes |
| **WebSockets and port forwarding** | **no** | **no** | **yes** |
| Dedicated IP | no | no | yes |
| Let's Encrypt, data transfer | unlimited | unlimited | unlimited |
| Price (zone.ee/et/veebimajutus/) | 9.95 / 11.95 € per month | 16.90 / 18.90 € | 30 / 33 € |

About the prices:
- The two figures are most likely annual and monthly billing; the page's
  toggle state could not be read.
- The VAT status of the shown prices was not determined. The comparison
  page says VAT is added to its add-on prices.
- Zone.ee announces that prices change from **01.01.2027**.

Node.js on Zone.ee (Zone.ee help article "Installing a Node.js application"):
- Node is installed automatically, latest LTS by default.
- A persistent process must be registered as a **PM2 application** in the
  control panel. There, the maximum memory per application is set.
- Ordinary HTTP uses an Apache `mod_proxy` backend port.
- **WebSocket needs port forwarding**, which needs **Pro** and a dedicated IP
  that support activates.
- The separate WSS article instead shows an Apache `.htaccess` `ws://`
  proxy rule (wstunnel) to the loopback IP. The two articles disagree; this
  must be confirmed with Zone.ee support.

Not stated anywhere that was read:
- CPU;
- idle or connection timeouts for proxied WebSockets;
- PM2 restart policy;
- limits on simultaneous connections;
- whether a relay is allowed (terms of service not read).

The Node.js version-change article returned 404.

**Feasibility.** On Pro, a small relay is feasible in principle: a PM2 Node
process using well under 100 MB, WSS through port forwarding, and the
existing certificate. Before choosing it, the owner should confirm with
Zone.ee:
1. which package `ainiki.ee` is on;
2. the WebSocket idle timeout. The relay will ping every 25 s regardless;
3. whether PM2 restarts the process after a crash and after server
   maintenance;
4. that a long-lived relay process is within the terms.

The shared IP observed suggests the account has no dedicated IP active,
which Pro port forwarding needs. That is an inference, not verified.

## Alternatives (prices as published 2026-12-06)

| Option | Price | Notes |
| --- | --- | --- |
| Zone.ee Pro (if not already on it) | 30 € (annual) / 33 € (monthly) per month as listed; change from 01.01.2027 announced | existing provider; DNS and certificate already there; upgrade is the owner's decision |
| Hetzner Cloud CPX02 (1 vCPU, 1 GB) | €5.49 (HEL1) / €6.49 (FSN1, NBG1) per month excl. VAT, IPv4 included | shown "currently unavailable" on the day checked |
| Hetzner Cloud CX23 (2 vCPU, 4 GB) | €5.99 per month excl. VAT | shown "currently unavailable" on the day checked |
| Tailscale Personal (option B in `PHASE8-PROTOCOL.md`) | $0, up to 6 users, unlimited devices, non-commercial | no relay host needed; a VPN app on every device |
| Cloudflare Tunnel | not verified (pages returned 404 or did not state it) | sees plaintext at its edge; not recommended |

## Recommended hosting architecture

1. **Do not upgrade or buy anything yet.** 8A is developed and tested with a
   relay running on the PC itself, on loopback and in a test profile, so the
   protocol can be verified without any host.
2. Prefer **existing paid infrastructure**. If `ainiki.ee` is already on
   Pro, the relay runs there, on the existing subdomain, after the four
   confirmations above. A cost-free alternative is Tailscale (option B),
   which needs no host at all.
3. If the package is not Pro, there are two choices for the owner: upgrade
   to Pro (about 30–33 € a month listed, the largest cost), or keep the
   current package for the static site and run the relay on a small VPS
   (about €6–7 a month excl. VAT, once available). A VPS would need a
   **new DNS record**: either point the existing `cortexchat` record at the
   VPS, or keep the subdomain on Zone.ee and proxy to the VPS. That is a DNS
   change and needs the owner's approval.

## Verified expected costs

| Item | Cost | Status |
| --- | --- | --- |
| Domain, subdomain, certificate | already paid | verified present (DNS, certificate) |
| Relay on current Zone.ee package | €0 extra **only if** already on Pro | package not verified |
| Zone.ee Pro | 30 / 33 € per month listed | prices change 01.01.2027 |
| VPS alternative | €5.49–6.49 per month excl. VAT | listed, currently unavailable |
| Tailscale alternative | $0 | listed, non-commercial |
| Android signed APK | €0 | no store needed |
| Google Play (optional) | one-time fee, not re-checked | optional |
| Apple Developer Program (optional, iPhone native) | not re-checked here (≈ US$99/year in `PHASE8-PLAN.md`) | optional; PWA is the free path |
| AI models | €0 | local models |

## PWA (8B) plan

- Installable manifest and a service worker that caches **the app shell
  only**. Conversation data is never cached; responses carry
  `Cache-Control: no-store`.
- Responsive and touch-first layout, reusing the existing design system;
  Estonian and English as today.
- Streaming over the encrypted session, with frames as defined in the
  protocol. Projects, memory views, uploads (chunked, encrypted, sized at
  both ends) and passkey sign-in.
- Sign-out is explicit: it deletes session keys, IndexedDB and caches.
- PWA devices are lower assurance (`PHASE8-PROTOCOL.md` §3): no confidential
  project or agent grant by default.

## Android (8C) plan

- A Capacitor wrapper around the same UI bundle; the UI ships **inside the
  APK**, never loaded from the relay.
- Keys are held in the Android Keystore (or wrapped by a Keystore key).
  Sign-in uses passkeys through Credential Manager, which needs
  `assetlinks.json` on the subdomain.
- Files are picked with the Storage Access Framework; uploads use the same
  encrypted path as the PWA.
- A signed release APK built in CI, with its SHA-256 fingerprint published.
  Updates are accepted only with the same signing key. Google Play is
  optional.
- Acceptance: a fresh install pairs only through the PC's QR code. A revoked
  device fails on its next request. Nothing readable is left after
  sign-out. Works over mobile data.

## iPhone (8D) plan

- A Capacitor wrapper with the bundled UI. Keys are wrapped by a Secure
  Enclave key in the Keychain (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`).
  Sign-in uses passkeys through `ASAuthorization`, which needs
  `apple-app-site-association`.
- Files come from `UIDocumentPicker`. App Transport Security needs TLS
  only, which the relay already has.
- Distribution needs the paid Apple Developer Program: TestFlight or the
  App Store. That is the owner's decision; **no membership is bought.**
- Without the membership, the **PWA in Safari** is the iPhone path, with the
  PWA limits above.
- Acceptance: as for Android, plus a TestFlight install.

No mobile application is built in this cycle.
