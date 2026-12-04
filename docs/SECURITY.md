# Security model

cortexchat is a personal assistant that runs on your own computer and holds
private data: your conversations, your memories and, optionally, API keys.
This page says what it protects against, how, and what it does not cover.

## What is protected

| Asset | Where it lives |
| --- | --- |
| Conversations, summaries, memories | SQLite file (`DATABASE_PATH`) on your disk |
| API keys, access password | `.env` in the install folder (plain text, git-ignored) |
| Local models | Ollama, on `127.0.0.1:11434` |

## Threats and defences

| Threat | Defence | Where |
| --- | --- | --- |
| **Another device on your network opens the app** | The server listens on `127.0.0.1` only. It listens on the network only when `CORTEXCHAT_NETWORK_ACCESS=true` **and** a password of 12+ characters is set; otherwise the launcher refuses to start. | `apps/web/scripts/start.mjs` |
| **A website you visit sends requests to the app on localhost (CSRF)** | State-changing requests must carry this app's own `Origin` (or no browser origin at all) and `Sec-Fetch-Site: same-origin`. Bodies must be `application/json`, which a cross-site page cannot send without a CORS preflight the app never answers. The session cookie is `SameSite=Lax`, `HttpOnly`. | `apps/web/lib/security/policy.ts` |
| **DNS rebinding** (an attacker's domain re-pointed at 127.0.0.1) | The `Host` header must be `localhost`, `127.0.0.1` or `[::1]` — or, in network mode, one listed in `CORTEXCHAT_ALLOWED_HOSTS` when that is set. Anything else gets 403. | `policy.ts` |
| **Unauthenticated access in network mode** | Every page and API call needs a signed session cookie (HMAC-SHA256, 30 days). Only the sign-in page is public. Wrong passwords are slowed down: after 5 failures, attempts are locked out for 30 s, doubling up to 15 min. Changing the password or `SESSION_SECRET` signs every device out. | `policy.ts`, `lib/security/session.ts`, `app/api/auth/login` |
| **Model output or retrieved text leaking data** (e.g. a markdown image pointing at an attacker's server, carrying your text in its URL) | Content-Security-Policy: images, scripts and connections only from the app itself; the app cannot be framed by other sites. Remote images in replies therefore do not load. | `apps/web/next.config.mjs` |
| **Malformed or oversized requests** | Every route validates its body against a schema (unknown fields rejected). Bodies over 1 MB (`CORTEXCHAT_MAX_BODY_BYTES`) are refused, measured on the bytes actually read. | `apps/web/lib/server/http.ts` |
| **Internal details in error messages** | In production, unexpected errors return a generic message with a reference id; the full error goes to the server log only. `/api/health` reports status, not secrets or paths. | `http.ts` |
| **Private text sent to a cloud service without you noticing** | Hosted models are used only if you configured a key; every cloud reply is labelled. `CORTEXCHAT_LOCAL_ONLY=true` disables hosted chat models and hosted embeddings entirely. Background summaries of a locally answered conversation are only ever made by a local model. | `apps/web/lib/server/providers.ts`, `jobs.ts`, `packages/memory/src/embeddings/resolve.ts` |
| **Someone on the network using your Ollama** | The Docker setup no longer publishes port 11434. On Windows, Ollama listens on localhost by default — leave `OLLAMA_HOST` unset. | `docker-compose.yml` |
| **Known-vulnerable dependencies** | `pnpm audit --prod` reported no known vulnerabilities when this was written; re-run it after dependency changes. | — |

## Turning on network access (phone, second PC)

1. In `.env` (install folder), set:

   ```
   CORTEXCHAT_NETWORK_ACCESS=true
   CORTEXCHAT_ACCESS_PASSWORD=<a long passphrase, 12+ characters>
   # optional, recommended: the only names the app may be reached at
   CORTEXCHAT_ALLOWED_HOSTS=my-pc.tailnet-name.ts.net
   ```

2. Restart cortexchat. Other devices now get a sign-in page.
3. Prefer a private network such as [Tailscale](https://tailscale.com):
   the app does not provide HTTPS itself, so on plain Wi-Fi the password
   and your chats travel unencrypted. `tailscale serve` adds HTTPS.

With Docker, also set `CORTEXCHAT_PUBLISH_ADDR=0.0.0.0` so the port is
published beyond the host's loopback interface.

## What this does not cover

- **It is not hardened for the public internet.** One shared password, no
  accounts, no TLS, no rate limiting beyond sign-in. Do not port-forward it.
- **Secrets in `.env` are plain text.** Anyone who can read your user
  profile can read them. Storing them in the Windows credential store
  (DPAPI) is planned (see `DEVELOPMENT-ROADMAP.md`).
- **The database is not encrypted.** Use BitLocker / full-disk encryption.
- **Other programs running as you** can read the database and call the
  local API directly. The request checks defend against browsers and other
  machines, not against malware already on the computer.
- **Prompt injection** in text you paste or (later) documents you load can
  still mislead the model. The CSP limits what a misled model can make the
  browser do; there are no tools or file access for it to abuse yet. Tool
  use must come with its own permission system.
- In Docker, the web container cannot tell which host interface a request
  arrived on; the loopback-only guarantee there comes from the port being
  published on `127.0.0.1`.

## Reporting a problem

Open an issue on the repository, or contact the maintainer privately for
anything you would not want public before a fix exists.
