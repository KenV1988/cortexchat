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
| Settings (mode, limits, per-model choices), model statistics | Same SQLite file; contain no secrets |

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
| **A "local" runtime that is not actually local** (a mistyped or hostile `OLLAMA_BASE_URL` / `LLAMACPP_BASE_URL`) | The runtime address must be `http(s)`, without embedded credentials, and point at this computer. Any other host is refused — for chat, model management and memory indexing — unless you list it in `CORTEXCHAT_TRUSTED_RUNTIME_HOSTS`. | `packages/providers/src/urlPolicy.ts` |
| **A cloud-backed model offered by the local runtime** (Ollama "cloud" models run on Ollama's servers) | Detected from `remote_host` / `remote_model` and the `:cloud` / `-cloud` name; treated as hosted: labelled, unavailable until you allow each one in Settings → Models, never used in local-only mode. | `apps/web/lib/server/modelRegistry.ts` |
| **A mode or a recovery path quietly reaching a hosted model** | No mode widens what is allowed; Private offline narrows it. After a local failure the app retries with a smaller context or another *local* model only. A model you picked explicitly is used or refused, not replaced. | `packages/core/src/router.ts`, `apps/web/lib/server/chatTurn.ts` |
| **Stored prompt injection / memory poisoning** (text that reads like an instruction ends up in memory and is replayed into later prompts) | Every new memory passes one gate that refuses instruction-like text. Memories are placed in the prompt under a heading that marks them as reference data, after the app's own rules, and their text is neutralised so no line can pose as a system message or a chat-template marker. Saved preferences and project instructions are stated to be subordinate to the app's rules, safety limits and tool permissions. | `packages/memory/src/ingest.ts`, `packages/core/src/sensitive.ts`, `packages/memory/src/contextAssembler.ts` |
| **The assistant's own guesses becoming "facts"** | Automatic extraction stores a statement as the user's only if its words are in a stored user message. Something only the assistant said is dropped unless the user's next message agrees. A weaker source never replaces a confirmed memory; the two are flagged as a contradiction. | `packages/memory/src/extraction.ts`, `ingest.ts` |
| **Secrets in memory** | Passwords, API keys, tokens, private keys, card and ID numbers are detected and refused at every entrance, including import. Other sensitive details wait for your approval (or are refused, by setting) and are never sent to a hosted model. | `packages/core/src/sensitive.ts`, `ingest.ts`, `recall.ts` |
| **Memory changed without you** | Memory is changed only by your own message, the Memory Center, or the validated extraction job. Read-only, Off, temporary and "don't learn from this conversation" are enforced in code for commands, extraction and the API (409), not by asking the model. Every change is versioned and logged. | `apps/web/lib/server/memoryTurn.ts`, `lib/server/memoryApi.ts` |
| **One project's information appearing in another** | A project's memories are not supplied to a conversation in another project unless the question names that project; with isolation on, nothing from outside the project is supplied, including quoted old messages. | `packages/memory/src/recall.ts`, `messageRecall.ts` |
| **Deleted information coming back** | Delete removes the memory, its versions, sources, graph links, index entry and vector. "Never learn again" stores salted word hashes (not the text); extraction, import and consolidation refuse the same information, old messages containing it are not quoted into other conversations, and project summaries are compiled from current memories only. Deleting a conversation removes its queued jobs. | `packages/memory/src/sqliteMemoryStore.ts`, `apps/web/lib/server/jobs.ts`, `memoryTurn.ts` |
| **A temporary chat leaving traces** | It is never handed to extraction, reads no memory, and its messages, index entries, summaries and jobs are deleted when it ends, at restart, or after 24 hours idle. | `jobs.ts` |
| **A hostile import file** | Validated against a schema; each record passes the same gate as any new memory; provenance and sensitivity in the file are not trusted. | `packages/memory/src/portability.ts`, `app/api/memory/import` |
| **Model downloads from an unknown source** | The app downloads models only through the local Ollama, by library name (no URLs, no registry override, `insecure` never set), only after you confirm, with the name and size shown. The source is Ollama's registry (`ollama.com`). | `apps/web/lib/server/modelActions.ts`, `app/api/models/pull` |
| **Diagnostics leaking private data** | Hardware detection reads CPU, memory, GPU, operating-system version and free disk space — no user name, computer name, serial numbers, network details or file listing. `/api/system`, the verification script and the Windows diagnostics script write no keys, paths or conversation text. | `packages/system/src/hardware.ts`, `scripts/verify-runtime.mjs`, `installers/windows/cortexchat-diagnostics.ps1` |
| **Someone on the network using your Ollama** | The Docker setup no longer publishes port 11434. On Windows, Ollama listens on localhost by default — leave `OLLAMA_HOST` unset. | `docker-compose.yml` |
| **Known-vulnerable dependencies** | `pnpm audit --prod` reported no known vulnerabilities when this was written; re-run it after dependency changes. | — |

## Agent tasks and tools (Phase 4)

An agent task lets a model ask the application to read files, change them
and start programs. The model is treated as untrusted: it may be wrong, and
it may be steered by text it reads.

| Threat | Defence | Limit |
| --- | --- | --- |
| A model reads or writes outside the project (by guessing a path, `..`, an absolute or UNC path, a drive letter, a link) | Every path is resolved against the approved workspace as text and on the real filesystem, links included; anything outside is refused before the tool runs | Windows forms are unit tested from Linux, not on Windows |
| Secrets in the project are read or committed | `.env`, keys, certificates and credential folders are unreadable to tools; a commit whose staged diff looks like it contains a secret is refused; child processes get no secret-looking environment variables | Pattern-based: a secret in an ordinary source file with an unusual shape is not recognised |
| The model does something the user did not want | Writing, running and anything high-impact need approval, decided outside the model and bound to the exact operation; high impact cannot be pre-approved | The user can still approve something harmful |
| **Prompt injection** through a file, command output, web-like text, a memory, a project note or an MCP server | Not solved by detection. The structure limits it: such text enters the prompt as marked data below the application's rules; it cannot grant a permission; whatever the model then asks for goes through the same validation, workspace guard and approval. A text scan adds a warning label, nothing more | A model that obeys injected text can still *ask* for a harmful action, and can misreport in its summary. The user sees the real request; the facts shown are from tool results |
| Malformed or invented tool calls | Unknown tools and arguments that do not match the schema are rejected, never "repaired" | — |
| Runaway loops | Limits on model calls, tool calls, rounds and time; repeated identical failures stop the task | — |
| Replay of a dangerous step after a crash | Unfinished non-read steps are marked unknown and never re-run automatically | The step may have half-completed; the user must look |
| Shell injection through arguments | `run_command` passes an argument array with no shell; shell scripts are a separate high-impact tool | — |
| A malicious MCP server | Local stdio only; never installed or started without approval; its descriptions and results are untrusted data; every tool call needs permission | The server process itself is unconfined and runs as the user |
| The task claims work it did not do | The result page and stored memory are built from tool results; the model's summary is labelled unverified | — |

**Isolation: there is none.** A program started by an agent task is an
ordinary process under your account. It is not in a container, a Windows
Job Object, AppContainer or a restricted token, and it is not cut off from
the network or from files outside the workspace. cortexchat controls which
program starts, with which arguments, and that you saw it first. Do not
approve a program you would not run yourself. A real sandbox is planned
with the desktop application (Phase 6).

Measurements of these controls: [`AGENT-BENCHMARKS.md`](AGENT-BENCHMARKS.md).

## Local-only and Private offline

There are two switches with the same effect on models:

- `CORTEXCHAT_LOCAL_ONLY=true` in `.env` — the hard switch. The app cannot
  turn it off; Settings shows it as locked.
- **Private offline** mode in the app — the same restriction, switched on
  and off from the composer or Settings. The composer shows "Offline" while
  either is active.

With either on: hosted chat models, hosted embeddings and cloud-backed
Ollama models are refused, including when one is named explicitly. This
restricts what cortexchat sends; it does not disconnect the computer from
the internet, and it cannot stop Ollama itself from contacting its own
servers — set `OLLAMA_NO_CLOUD=1` for Ollama if you want that off at the
source (the Docker setup does).

Models run with whatever permissions the app gives them. There are no
tools yet, so a model can only produce text; when tools arrive
(roadmap Phase 4) they must be granted by the permission system, never by
model output, a stored memory or a mode.

For agent tasks, local-only mode also means: a task cannot be given a
hosted model; a tool that needs the network (`git_push`, a network program,
a package install) is refused before it starts, without an approval being
offered. A program that *is* allowed to start is not network-isolated by
cortexchat. Remote MCP servers cannot be connected in any mode.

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
  profile can read them. Moving them to Windows Credential Manager is
  planned; see the approach below.
- **Resource limits are not a sandbox.** They keep the app from loading a
  model that does not fit; they do not confine the model runtime.
- **The database is not encrypted.** Use BitLocker / full-disk encryption.
- **Other programs running as you** can read the database and call the
  local API directly. The request checks defend against browsers and other
  machines, not against malware already on the computer.
- **Prompt injection** in text you paste or (later) documents you load can
  still mislead the model. The CSP limits what a misled model can make the
  browser do; there are no tools or file access for it to abuse yet. Tool
  use must come with its own permission system.
- **The instruction-like-text filter is pattern-based.** It stops the
  known forms; treat it as one layer. The stronger protection is that
  memory is always presented as data and can grant nothing.
- **"Never learn again" is a cautious match** on most of a statement's
  words. A heavily reworded version can be learned again.
- **Deleting a memory does not delete the conversation** it was said in;
  delete the conversation too if the text itself must go.
- **Memory protections were verified with tests and a stand-in model.**
  How a real model behaves when shown a poisoned memory was not tested.
- In Docker, the web container cannot tell which host interface a request
  arrived on; the loopback-only guarantee there comes from the port being
  published on `127.0.0.1`.

## Planned: secrets in Windows Credential Manager

Investigated in Phase 2; **not implemented**. Proposed approach for the
desktop/security phase:

- **What moves:** `OPENROUTER_API_KEY`, `OPENAI_API_KEY`,
  `ANTHROPIC_API_KEY`, `CORTEXCHAT_ACCESS_PASSWORD`, `SESSION_SECRET`.
  Non-secret configuration stays in `.env`.
- **Where:** generic credentials in the user's Windows Credential Manager
  (`CredWrite` / `CredRead` / `CredDelete` from `advapi32`, type
  `CRED_TYPE_GENERIC`, target names such as `cortexchat/OPENROUTER_API_KEY`,
  persistence `CRED_PERSIST_LOCAL_MACHINE`). Entries are encrypted with the
  user's logon credentials (DPAPI) and are visible to the user in Control
  Panel → Credential Manager. No administrator rights are needed.
- **How to reach it from Node, in order of preference:**
  1. In the Electron build, `safeStorage` (DPAPI on Windows, Keychain on
     macOS, libsecret on Linux) — already part of Electron, no new
     dependency; the encrypted blob is stored in the app's data folder.
  2. For the plain Node server started by the `.bat`, a small maintained
     native binding to the three `Cred*` calls. The long-used `keytar` is
     archived, so a maintained alternative must be chosen and audited when
     the work starts — the choice was not verified in this phase.
  3. Without any native module: a PowerShell helper cannot read generic
     credentials with built-in cmdlets, so the fallback is DPAPI directly
     (`[System.Security.Cryptography.ProtectedData]`) writing an encrypted
     file. This works on every Windows 11 install but starts a process per
     read, so values would be read once at start-up.
- **Loading:** `apps/web/scripts/start.mjs` reads the store before the
  server starts and fills `process.env` for values that `.env` does not
  set, so the rest of the code — which only reads `process.env` — does not
  change. `.env` keeps working, for Docker, Linux and macOS.
- **Writing:** a local-only settings form posts a key to a route that
  writes it to the store and never returns it; the page shows only
  "configured / not configured", as today. Such a route must stay
  unreachable in network mode without a session and must never log the
  value.
- **Migration:** on first run with the store available, offer to move keys
  found in `.env` into the store and blank them in the file — only with
  the user's confirmation, because it rewrites a file they own.
- **Limits to state honestly:** this protects against other users of the PC
  and against the file being copied or backed up; it does not protect
  against malware running as the same user, which can ask Windows for the
  same credentials.

## Reporting a problem

Open an issue on the repository, or contact the maintainer privately for
anything you would not want public before a fix exists.
