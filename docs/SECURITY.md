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
| **A website you visit sends requests to the app on localhost (CSRF)** | State-changing requests must carry this app's own `Origin` (or no browser origin at all) and `Sec-Fetch-Site: same-origin`. Bodies must be `application/json` — or `application/octet-stream` on the file-upload routes only — neither of which a cross-site page can send without a CORS preflight the app never answers. The session cookie is `SameSite=Lax`, `HttpOnly`. | `apps/web/lib/security/policy.ts` |
| **DNS rebinding** (an attacker's domain re-pointed at 127.0.0.1) | The `Host` header must be `localhost`, `127.0.0.1` or `[::1]` — or, in network mode, one listed in `CORTEXCHAT_ALLOWED_HOSTS` when that is set. Anything else gets 403. | `policy.ts` |
| **Unauthenticated access in network mode** | Every page and API call needs a signed session cookie (HMAC-SHA256, 30 days). Only the sign-in page is public. Wrong passwords are slowed down: after 5 failures, attempts are locked out for 30 s, doubling up to 15 min. Changing the password or `SESSION_SECRET` signs every device out. | `policy.ts`, `lib/security/session.ts`, `app/api/auth/login` |
| **Model output or retrieved text leaking data** (e.g. a markdown image pointing at an attacker's server, carrying your text in its URL) | Content-Security-Policy: images, scripts and connections only from the app itself; the app cannot be framed by other sites. Remote images in replies therefore do not load. | `apps/web/next.config.mjs` |
| **Malformed or oversized requests** | Every route validates its body against a schema (unknown fields rejected). Bodies over 1 MB (`CORTEXCHAT_MAX_BODY_BYTES`) are refused, measured on the bytes actually read; file uploads have their own limit (`CORTEXCHAT_MAX_UPLOAD_BYTES`, at most 50 MB). | `apps/web/lib/server/http.ts` |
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

**Isolation depends on what the computer has.** By default a program
started by an agent task is an ordinary process under your account: not
in a container, a Windows Job Object, AppContainer or a restricted token,
and not cut off from the network or from files outside the workspace.
cortexchat controls which program starts, with which arguments, and that
you saw it first. Do not approve a program you would not run yourself.

Where bubblewrap (Linux) or a running Docker / Podman engine with a local
image is found *and a probe shows it really isolates*, a program that
must be isolated runs there: it sees only the workspace and has no
network. **On Windows without Docker Desktop there is no such backend**,
and a program that must be isolated is refused. Full detail, including
what was and was not run on a real machine:
[`EXECUTION-ISOLATION.md`](EXECUTION-ISOLATION.md).

**Where a program runs** (`packages/agent/src/execution.ts`,
`isolation.ts`; reported by `GET /api/system` under `agents.execution`
and `agents.isolationStatus`):

| Place | What the operating system confines | Available |
| --- | --- | --- |
| Built-in tools | Run inside cortexchat; reach only paths the workspace guard returned; start no program | Always |
| Local process | **Nothing.** An ordinary process under your account | Always |
| Network-isolated process | The network only: an empty network namespace. **Files are not isolated** | Linux, if a probe at start-up shows the system allows it |
| bubblewrap | Files (workspace only, empty home), network, process tree. No memory limit. Shares the kernel | Linux with `bwrap` installed and permitted |
| Container | Files, network, memory, process count, process tree. Shares the kernel of the host or of the engine's virtual machine | Docker or Podman running, image already on the computer |
| WSL, Windows Sandbox | — | Detected and reported only; cortexchat runs nothing in them |
| Remote container | — | Reserved name; no implementation; never selected |

How the place is chosen (the setting "Isolate programs", default
*automatic*): in offline mode a program that needs the network is
refused; any other program runs isolated, or — where no backend exists —
**is not started at all**. After a task has read outside content, a
program must be isolated as well, and is **refused, not run unprotected,**
where the computer cannot do that. In every other case it is a local
process after your approval. The user can choose *always* (every program
must be confined to the workspace) or *approval only* (never required
outside offline mode; programs run not isolated).

A plain process and a network namespace are not sandboxes, and the app
does not call them one. bubblewrap and containers narrow what a program
can reach; they share a kernel with the host and are not described as a
guarantee.

Measurements of these controls: [`AGENT-BENCHMARKS.md`](AGENT-BENCHMARKS.md).

## Documents, pictures and research (Phase 5)

Files you upload, pictures, and web pages are all **untrusted content**:
they may be malformed on purpose, and their text may be written to steer
a model.

| Threat | Defence | Limit |
| --- | --- | --- |
| A program or script disguised as a document (`invoice.pdf.exe`, a renamed executable) | The type is decided from the file's bytes; programs, installers, scripts recognised by content, archives and unknown binary data are refused and not stored | A file that really is a document of a supported type is accepted whatever it contains |
| A file built to exhaust memory or time (zip bomb, deeply nested XML, a huge sheet, a parser loop) | Limits on entries, unpacked size, compression ratio, XML part size and depth, pages, rows, text; parsing in a separate process per file with a time limit, a heap ceiling of its own, a ceiling on its total memory, its own temporary folder and no keys in its environment; the process is killed at a limit | **A separate process is not a sandbox** — it runs under the same account and protects availability only |
| Macros, scripts, formulas, embedded objects or external links in a document | Never run, evaluated or followed. Macro-enabled files are read as data | — |
| A path inside an archive-based file escaping the store (`../..`) | Office and OpenDocument files are unpacked in memory only; entry names are never used as paths on disk | — |
| A stored file running in the app's own origin when opened | Downloads are attachments with `nosniff` and a Content-Security-Policy that allows nothing; only PNG, JPEG, WebP, PDF and plain text may display inline; HTML, SVG and XML are always downloads | — |
| **Prompt injection in a document, a picture's text or a web page** | Not solved by detection. Such text enters a prompt only as numbered evidence under a data heading, below the app's rules; it cannot grant a permission or start a tool. A research run has no tools beyond search and retrieval. In an agent task, once outside content was read, every write and program start needs a fresh approval and standing grants stop applying. A pattern scan adds a warning label, nothing more | A model can still be misled into writing something false, or into *asking* for a harmful step, which you then see |
| Invented citations | Every marker is checked against the evidence actually supplied; unknown markers are removed before the reply is stored | A real citation does not prove the sentence matches its source |
| One project's documents appearing in another conversation | Scope is computed before any search: attachments, the project's collections, collections picked for the message. No unscoped search exists | A conversation that may read a collection may read all of it |
| Project documents sent to a cloud service unnoticed | With a hosted model only attachments and explicitly picked collections are supplied, and the reply says what was withheld. Document embeddings and OCR are local only | What you attach or pick for a hosted reply is sent to that service |
| An approved folder exposing secrets | Drive roots, the home folder, system folders, the app's data and known secret folders cannot be approved; hidden entries, links, key files and `.env` files are never indexed | A list of names, not a secret detector: a password in `notes.txt` is indexed |
| Deleted documents lingering | Deleting removes the file, all versions, text, passages, index entries, vectors, thumbnails and the source copies under earlier replies | A reply that quoted the document keeps its own text |
| **Server-side request forgery** — a search result or a page sending the app to an internal address | http/https only; loopback, private, link-local, metadata and internal names refused, on the address, on every address it resolves to, and on every redirect; the connection is pinned to the checked address; the app's own port and the model runtime are always refused | Hosts you list in `CORTEXCHAT_RESEARCH_ALLOWED_PRIVATE_HOSTS` are readable |
| A hostile web server (endless or huge response, redirect loop, binary download) | 15 s, 5 MB after decompression, 5 redirects, text-like content types only, per-host rate limit; no scripts run; no cookies or credentials sent | — |
| Private data leaking into a search query | Secrets are refused. Text the task read from memory, documents or files is not sent unless you typed it or approve exactly that text; a research run leaves such a query out | **Word-based.** A private fact the model rewords is not recognised |
| Research running when you did not want the internet used | Needs a configured search service, the internet switch for that task, and offline mode off; fixed limits on searches and sources | — |
| A generated file carrying something executable | Built by the app from a validated specification: no macros, no scripts, no external references; formulas checked; reopened and validated before it is offered; never overwrites | The words and numbers a model put in the specification can be wrong |
| Wrong arithmetic presented as fact | Calculations on tables are done by the application in exact decimals; a missing column is an error | The sentence a model writes around a figure is still the model's |

**What offline mode does and does not do for research.** In local-only or
Private offline mode the app refuses research and the web tools before
any request is made. That is a rule inside the application. It is not a
firewall and not machine-wide network isolation: it does not stop the
operating system, Ollama or any other program from using the network.

Measurements: [`PHASE5-BENCHMARKS.md`](PHASE5-BENCHMARKS.md). Details:
[`DOCUMENTS.md`](DOCUMENTS.md), [`KNOWLEDGE.md`](KNOWLEDGE.md),
[`RESEARCH.md`](RESEARCH.md), [`ARTIFACTS.md`](ARTIFACTS.md).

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

Models run with whatever permissions the app gives them. Tools are
granted by the permission system, never by model output, a stored memory,
a document, a web page or a mode.

For agent tasks, local-only mode also means: a task cannot be given a
hosted model; internet research cannot be started; a tool that needs the
network (`web_search`, `web_fetch`, `git_push`, a network program, a
package install) is refused before it starts, without an approval being
offered. A program that may start is started network-isolated where the
system offers that (Linux, verified at start-up); where it does not —
**including Windows today** — programs are not started at all in
local-only mode. An MCP server is refused in local-only mode unless it
was started network-isolated. Remote MCP servers cannot be connected in
any mode.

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

## Release audit (Phase 7)

A read-only review of the whole application before the first Windows
release candidate. What it found and what was done:

| Finding | Severity | Status |
| --- | --- | --- |
| A repository's own `.git/config` (or an included file) could name a program that `git status`, `git diff` or `git log` would run: a `filter.*` driver with `.gitattributes`, `diff.*.textconv`, `gpg.program` with `log.showSignature`, and similar keys (hooks, `core.fsmonitor` and the pager were already switched off on the command line). An agent task on a downloaded repository could therefore start a program without an approval. | High | **Fixed.** The Git tools read the local and worktree configuration (`git config --list -z --includes`) before every call and refuse the call when a key that names a program is set (`DANGEROUS_GIT_CONFIG`, `packages/agent/src/tools/git.ts`). Writes into any `.git` folder at any depth, including `commondir` and `gitdir` files, are refused by the workspace guard. Regression tests create a filter that would write a marker file and check that the marker never appears. |
| The desktop shell ran Electron 33, which no longer gets security fixes. | Medium | **Changed to Electron 45.6.1**, a line Electron currently supports (an interim move to 42.11.18 reached end of support). better-sqlite3 13.2.0 uses Node-API and ships its Windows binary inside the npm package, so one binary serves Node and Electron and building needs no C++ compiler; the build checks the bundled binary and loads it in Electron. Verified on Linux; not yet run on Windows. |
| `checkFormula` did not refuse `INFO()` and `CELL("filename")`, which reveal facts about the computer that opens the file. | Low | **Fixed** (see below). |
| Hard links on NTFS inside an approved folder can point at a file outside it. | Low | Pre-existing, documented in `EXECUTION-ISOLATION.md`; the guard checks the real path but cannot see the other names of a hard-linked file. |

Checked and found in order: IPC sender checks and the preload bridge,
navigation and new-window blocking, the content security policy, Host and
Origin admission and DNS-rebinding defence in `middleware.ts`, the desktop
token comparison (`timingSafeEqual`), the environment passed to started
programs, the execution router failing closed when an isolation backend is
missing, MCP refused in offline mode unless network isolation is
available, `SafeFetcher` on every outside address, backups without
secrets, and `pnpm audit --prod`.

The renderer sandbox (`sandbox: true`, context isolation) protects the
window from page content. It does **not** isolate programs an agent task
starts; those are described in `EXECUTION-ISOLATION.md`.

## Confidential projects and devices (Phase 8A-0)

A project marked confidential is supplied only to conversations and tasks
inside it. The decision is `decideAccess` (`packages/core/src/access.ts`),
applied on the server to:
- recall, exact values, vectors and the graph;
- summaries and message recall;
- extraction and memory commands;
- document collections;
- agent task creation.

The details are in `docs/PHASE8A0.md`. This controls what reaches a model
on behalf of a conversation. It is not encryption at rest, and it does not
hide data from the person using the PC.

## Remote access (Phase 8A, local relay only)

Remote access is off by default. It can be switched on only in
Settings → Remote access. Three things turn it off at once, ending every
session and stream:
- switching it off;
- Private offline mode;
- `CORTEXCHAT_LOCAL_ONLY`.

In this version the relay must run on this computer (loopback). The setting
refuses any other address, and the relay refuses to bind anywhere else.

**The connection.** The PC connects out to the relay and opens no
listening port. The backend and Ollama stay on loopback. Devices pair only
when the owner shows a one-time code at the PC and approves the device
there, after comparing six digits derived from the handshake. Every frame
is encrypted and authenticated end to end with Noise (`noise-handshake` on
libsodium). The relay sees metadata only, never content or keys.

**What a device can reach.** A paired device reaches a fixed list of
operations, not the local HTTP routes. Each request is authorized from the
server's own device record, found by the device's handshake key, at:
- each operation;
- each stream part;
- each result;
- each agent tool call.

New devices have no grants. A browser (PWA) device can never get a
confidential project or agent permissions.

The protocol, its limits and its audit status are in
`docs/PHASE8-PROTOCOL.md` §6. Relay operation and what must happen before
any public relay are in `docs/PHASE8-RELAY.md`.

**Not claimed.**
- No security against the internet is claimed: everything was tested
  through loopback only.
- The protocol composition has not been reviewed independently.
- A compromised web host could change a PWA's code, and end-to-end
  encryption does not prevent that (`docs/PHASE8-PROTOCOL.md` §3).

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
- **Prompt injection** in text you paste, documents you load or web pages
  a research task reads can still mislead the model. The CSP limits what
  a misled model can make the browser do, and the permission system
  limits what it can make the application do; neither makes its text
  trustworthy.
- **Offline mode is application policy,** not a firewall. See above.
- **Research was checked against local fixtures only,** never against
  real websites or a real search engine.
- **The parsing process and the network namespace are not sandboxes.**
- **No isolation backend was run on a real machine for this repository's
  checks:** the development container allows neither namespaces nor a
  container engine. bubblewrap and container isolation are covered by
  tests of the exact command line and of the fail-closed policy; the tests
  that prove a program cannot reach the network or other files run only
  where a backend works ([`EXECUTION-ISOLATION.md`](EXECUTION-ISOLATION.md)).
- **Documents, pictures and generated files are stored unencrypted** in
  the data folder, like the database.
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
