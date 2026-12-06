# Phase 8 — connection, encryption, pairing and remote-agent design

Status: **design only, nothing implemented or deployed** (2026-12-06). It
must be reviewed and its acceptance criteria accepted before 8A writes any
network code. It refines `docs/PHASE8-PLAN.md`; where they differ, this file
is newer.

## 1. Connection options compared

Goal: phone/laptop reaches the owner's PC; no inbound port, no router change,
no public Ollama/backend/filesystem/agent interface, an owner switch that ends
everything at once.

| Option | What sees plaintext | Who can inject code into the client | Inbound port | Extra software on PC | Cost | Fit |
| --- | --- | --- | --- | --- | --- | --- |
| **A. Own relay on `cortexchat.ainiki.ee`** (outbound WSS from PC, app-level E2E) | nobody but the endpoints, if E2E is correct | whoever controls the relay host **for browser/PWA clients**; nobody for native apps | none | none | Zone.ee Pro or a small VPS (§7) | uses the prepared subdomain; full control; we must build and review it |
| **B. Private network (WireGuard mesh, e.g. Tailscale)**, PC serves the app itself over the tailnet | nobody (WireGuard end to end; DERP relays see ciphertext) | the PC itself serves the UI; the coordination service can add nodes unless "tailnet lock" is on | none | VPN client + adapter on PC and phones | free personal tier (up to 6 users) | strong and simple; third-party control plane; not on `cortexchat.ainiki.ee`; every device needs the VPN app |
| **C. Hosted tunnel (Cloudflare Tunnel, ngrok)** | the provider's edge terminates TLS: it sees plaintext unless app-level E2E is added | the provider (it serves the bytes) | none | tunnel daemon | free tiers exist (not verified here) | adds a party that sees traffic; no gain over A |
| **D. Port forwarding / DDNS** | — | — | **yes** | — | €0 | rejected: exposes the PC |

**Conclusion.** A relay is *not* automatically the most secure choice. For a
browser/PWA client, option B is stronger against a malicious server, because
the UI code comes from the owner's own PC rather than from a web host. Option
A is chosen as the **default product path** because it uses the owner's
domain, needs no VPN on every phone and keeps the relay under the owner's
control. It is accepted together with the limits in §3, mainly the rule that
the PWA is a lower-assurance client. Option B stays documented as the
recommended route for owners who accept a VPN app. A later version may
support both, because the PC side is the same in each: one authenticated,
encrypted session per device.

Common rules for every option:
- the backend keeps binding to `127.0.0.1`;
- Ollama stays on loopback;
- the connector is part of the desktop app, off by default, and not
  reachable from the LAN;
- turning it off, or Private offline mode, closes every session and stream
  at once;
- sleep pauses remote access.

## 2. End-to-end protocol (device ⇄ PC)

No custom cryptography: only constructions from a maintained library, chosen
by these criteria:
- an audited or widely deployed implementation;
- constant-time primitives;
- the same library for Node (desktop), the browser and Capacitor.

Candidates are libsodium (`sodium-native` on the PC; `libsodium-wrappers` in
the browser and apps) and a maintained **Noise Protocol Framework**
implementation built on it. Selecting the exact package, and checking its
audit status, is an 8A task. **Audit status was not verified in this
cycle.**

- **Identities.** The PC has a long-term X25519 static key (Noise) and an
  Ed25519 signing key. Both are generated locally and the private parts are
  stored with DPAPI (`safeStorage`), like the other secrets. A device has
  its own static key pair:
  - Android: generated in the Keystore where the algorithm is supported;
    otherwise it is wrapped by a Keystore AES key.
  - iPhone: wrapped by a Secure Enclave P-256 key (the Enclave does not do
    X25519).
  - PWA: a non-extractable WebCrypto key where possible; otherwise
    IndexedDB, which counts as weaker (§3).
- **Handshake.** `Noise_IKpsk2_25519_ChaChaPoly_BLAKE2b` for pairing and
  `Noise_IK_25519_ChaChaPoly_BLAKE2b` afterwards:
  - mutual authentication: each side pins the other's static key from
    pairing;
  - forward secrecy from the ephemeral keys;
  - the device's identity is hidden from the relay;
  - the pairing pre-shared key comes from the QR code (§4).
- **Transport.** Noise transport messages (ChaCha20-Poly1305 with a 64-bit
  counter nonce):
  - each frame is authenticated, and an out-of-order or replayed frame
    fails to decrypt, so the session is closed;
  - application frames also carry a sequence number and a request id, so a
    dropped frame is detected instead of silently skipped;
  - a reconnect is a new handshake, never a resumed counter.
- **Session limits.**
  - Rekey (Noise `Rekey()`) every 10,000 frames or 30 minutes.
  - A session ends after 12 hours or 15 minutes idle.
  - The PC refuses a session for a device that is revoked, expired or has
    no grants. It checks this at handshake time and again for **every
    request** (`decideAccess`), so revocation needs no session list to be
    correct.
- **Key rotation.**
  - A device rotates its static key by re-pairing.
  - The PC rotates its key with a statement signed by its old Ed25519 key.
    Devices accept the new key only through an authenticated session under
    the old key; otherwise they must re-pair.
- **Device loss.** Revoke it at the PC; the next frame fails. The relay is
  also told to drop the device's sockets, but correctness does not depend on
  the relay.
- **PC loss.** The PC is the root of trust. A restored backup holds data,
  not the DPAPI-protected keys, so every device is re-paired. There is no
  cloud account to recover; possession of the PC is the recovery factor.
- **The relay sees** only connection metadata: which device connects (a
  routing id), when, and frame sizes and timing. It sees no content, project
  names, file names or keys. Padding frames to size buckets reduces size
  leakage; timing leakage remains.

## 3. Malicious relay serving the PWA — threat model

Assume `cortexchat.ainiki.ee` is fully compromised: the hosting account, the
server or the TLS key, for example through a Zone.ee account takeover.

- **Browser / PWA:** **end-to-end encryption does not protect this client.**
  The attacker serves modified JavaScript. That code runs with the page's
  full authority: it can read decrypted content, use the device key (even a
  non-extractable key can be *used* by script) and send requests the
  device's grants allow. Service workers, Subresource Integrity and CSP are
  all delivered by that same origin, so they do not stop it. A passkey limits
  phishing on other origins, not code served on the legitimate one.
  - **Consequence:** a PWA device is only as trustworthy as the web host.
  - **Policy:** a PWA device gets no confidential-project grant and no agent
    permission by default. Both need an extra owner confirmation at the PC
    that names this risk. Its grants should be narrow, and short session
    lifetimes limit how long a compromise can act.
  - **Detection, not prevention:** a published hash of each PWA release
    could let the owner check the served bundle. Browsers do not enforce it.
- **Native Android / iPhone app:** the UI code comes from the signed app
  package, not from the relay. A malicious relay can only drop, delay or
  replay ciphertext (refused) and observe metadata. The app accepts updates
  only from its signing key: the store, or the APK signature for direct
  installs. Residual risks: a compromised build machine or signing key, and
  a compromised phone OS.
- **Desktop (Windows):** the desktop app is the PC endpoint. The relay
  cannot change its code; updates come from the signed installer. The relay
  can deny service and see metadata, nothing more.

Per-client guarantees under a malicious relay:

| Client | Confidentiality of content | Integrity of requests | Code integrity |
| --- | --- | --- | --- |
| Desktop (PC) | holds | holds | installer signature (owner-built today) |
| Android native | holds | holds | APK signature |
| iPhone native | holds | holds | App Store / TestFlight signature |
| Browser / PWA | **not guaranteed** | **not guaranteed** | trusts the web host |

**Trusted distribution and authenticated updates.** Native builds come from
CI with the signing key kept off the relay, and the APK fingerprint is
published.
- The relay never serves native updates.
- The PWA could be served from a separate static host to split trust, but
  that is still a web host. It does not raise the PWA to native level.

## 4. Authentication and pairing

- **Pairing starts only at the PC.** The owner picks "Add device" in the
  desktop app. It shows a QR code containing:
  - the relay URL;
  - a fingerprint of the PC static key;
  - a 128-bit one-time secret, used as the Noise PSK;
  - an expiry of 5 minutes.

  The code is single use and is never sent to the relay in clear: the relay
  only learns a random pairing routing id.
- The device scans the code and generates its key pair, then runs the
  `IKpsk2` handshake. Both screens show a 6-digit code derived from the
  handshake hash, and the owner confirms the match **at the PC**.
- The owner then names the device and sets its grants at the PC: projects,
  read/write, memory, documents, uploads, agent permissions and an expiry.
  This creates the `devices` row (8A-0 schema).
- **Passkeys (WebAuthn).**
  - Relying party ID is `cortexchat.ainiki.ee`, deliberately not
    `ainiki.ee`, so no other subdomain can use the credentials.
  - User verification is required, and the authenticator is resident when
    the platform allows.
  - The relay uses the passkey only to admit a connection (rate limiting,
    denial of service). **That authentication grants nothing on the PC.**
    The PC sends its own WebAuthn challenge through the encrypted session
    and verifies the assertion against the credential key it stored at
    pairing (`devices.credential_id`), plus the Noise static key.
  - Native apps need `/.well-known/assetlinks.json` and
    `apple-app-site-association` on the subdomain, which is a deployment
    step.
- **Revocation** sets `revoked_at`. The connector then closes the device's
  sessions, aborts its streams through their AbortControllers, and pauses
  its running agent tasks at their next step. Pending approvals requested
  from that device are refused. Every later request is refused by
  `decideAccess` in any case.
- **Session termination:** "Sign out" on the device deletes its session
  keys and the PWA caches. "End all remote sessions" at the PC does the
  same from the PC side.
- **Account recovery:** there is no remote account. The owner recovers at
  the PC by revoking and re-pairing devices.

**Acceptance criteria before production authentication is built:**
1. A pairing code is single use, expires in 5 minutes or less, is shown
   only on the PC and does not pass through the relay readable.
2. Relay authentication alone gives no access: a test relay that forges
   "authenticated" gets nothing from the PC.
3. A revoked device fails on its next frame, and its open stream stops
   within 1 second.
4. Replayed, reordered and modified frames are refused.
5. A device without a grant gets nothing; confidential needs its own grant.
6. The PWA risk is shown at the PC before a PWA device gets a confidential
   or agent grant.
7. No secret appears in logs; the audit holds ids only.

## 5. Remote agent tasks

- Off by default for every device. The separate permissions are read files,
  create files, edit files, execute commands, Git and network; workspace
  access comes from the project grant.
- Every tool call is decided twice at **execution time**:
  - `decideAgentOperation` (core): is the device still allowed, with remote
    access on, not revoked, a grant for the project and this specific
    permission;
  - the existing permission engine (`decide`, `packages/agent`) with the
    workspace guard.

  Neither the model, nor a file, nor the device can widen either decision.
- Executing a command, and every high-impact operation, needs approval **at
  the PC**. A device cannot approve them in the first version. Other
  approvals from a device need a fresh passkey check and stay bound to the
  operation hash, as today.
- There is no terminal, no shell string and no bypass of the workspace
  guard. Programs still go through `runProcess` with an argument array.
- Revocation, expiry or remote access switched off during a task: the next
  step is refused, the task pauses with "access withdrawn", and a step that
  was mid-flight follows the existing "outcome unknown" rule.
