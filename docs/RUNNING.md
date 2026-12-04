# Running cortexchat on every platform

cortexchat is one codebase — a web app that installs as an app (PWA) on
desktop, Android, and iOS. There are no separate native builds; that's the
honest current state (native wrappers via Tauri/Expo are on the roadmap).
The server runs on one machine (your PC, a home server, or a cloud box) and
every device connects to it.

## 0. Prerequisites (server machine)

1. **Node.js 20+** — https://nodejs.org (check: `node --version`)
2. **pnpm 9+** — `npm install -g pnpm` (check: `pnpm --version`)
3. **Ollama** (optional but strongly recommended — it's what makes local,
   free, offline answers possible): install from https://ollama.com.
   You do not need to pull models by hand: once cortexchat is running,
   open **http://localhost:3000/setup**. It detects the computer's memory
   and graphics card, shows which models fit, and downloads the one you
   choose after you confirm the size. Any model you pulled yourself with
   `ollama pull` is picked up automatically as well. For semantic memory
   search, also install an embedding model, for example:

   ```bash
   ollama pull embeddinggemma
   ```

   With no Ollama at all, cortexchat still works if you give it a key for
   a hosted provider — every such reply is marked as cloud.

## 1. Web (this is the base — every other platform builds on it)

```bash
git clone https://github.com/KenV1988/cortexchat.git
cd cortexchat
pnpm install
cp .env.example .env    # optional: add a FREE OpenRouter key — see below

pnpm build              # compiles the workspace packages
pnpm dev                # starts the app at http://localhost:3000
```

**Everything is free.** With Ollama running you need no keys at all. To
also unlock the strongest free open-source cloud models (Llama 3.3 70B,
DeepSeek R1, Qwen 72B — used automatically for hard questions), create a
free account at https://openrouter.ai, generate a key at
https://openrouter.ai/keys (no payment method required), and put it in
`.env` as `OPENROUTER_API_KEY`. The default model registry only ever uses
OpenRouter's `:free` models, so there is nothing to be billed for. Free
models are rate-limited; if one is retired, pick a replacement at
https://openrouter.ai/models?max_price=0 and edit `config/models.yaml`.

Open **http://localhost:3000** and chat. The badge under each answer shows
which model handled it and why.

For a production server instead of dev mode:

```bash
pnpm --filter @cortexchat/web run build
pnpm --filter @cortexchat/web start
```

Both `pnpm dev` and `start` go through `apps/web/scripts/start.mjs`, which
reads the `.env` file in the repository root and listens on this computer
only (`127.0.0.1`).

Or with Docker (bundles an Ollama sidecar automatically):

```bash
docker compose up --build
# then open http://localhost:3000/setup to choose and download a model
```

The web port is published on `127.0.0.1` only and the Ollama port is not
published at all (see [SECURITY.md](SECURITY.md)).

## 2. Desktop app (Windows / macOS / Linux)

With the server running (step 1):

1. Open **http://localhost:3000** in **Chrome** or **Edge**.
2. Click the **install icon** in the address bar (a monitor-with-arrow
   glyph, right end of the URL bar), or menu → *Cast, save and share* →
   *Install page as app…* (Chrome) / *Apps → Install this site as an app*
   (Edge).
3. cortexchat opens in its own window, gets its own icon in your
   Start menu / Dock / app launcher, and launches like any desktop app.

Firefox and Safari on desktop don't support PWA install; just bookmark it,
or use Chrome/Edge for the install experience.

## 3. Android

Your phone needs to reach the server, so both must be on the same Wi-Fi
network (or connected via a VPN like Tailscale).

1. Allow the server to be reached from your network. This is off by
   default and needs a password — add to `.env` and restart:

   ```
   CORTEXCHAT_NETWORK_ACCESS=true
   CORTEXCHAT_ACCESS_PASSWORD=<a long passphrase, 12+ characters>
   ```

   The phone will show a sign-in page once. Read
   [SECURITY.md](SECURITY.md) first: on plain Wi-Fi the connection is not
   encrypted.

2. Find the server machine's LAN address: `ip addr` (Linux),
   `ipconfig` (Windows), or System Settings → Wi-Fi (macOS). It looks like
   `192.168.1.23`.
3. On the phone, open **Chrome** and go to `http://192.168.1.23:3000`.
4. Menu (⋮) → **Add to Home screen** → **Add**. cortexchat appears on your
   home screen with its icon and opens standalone (no browser chrome).

> Note: over plain-HTTP LAN addresses, Android installs this as a
> home-screen shortcut rather than a "full" PWA — visually identical in
> use. If you want the full install prompt (or access from outside your
> home), put the server behind HTTPS: the easiest paths are
> [Tailscale](https://tailscale.com) (`tailscale serve 3000` gives you a
> private HTTPS URL on every device) or a Cloudflare Tunnel.

## 4. iOS / iPadOS

Same network setup as Android (steps 3.1–3.2), then:

1. On the iPhone/iPad, open **Safari** (must be Safari — other iOS browsers
   can't add PWAs) and go to `http://192.168.1.23:3000`.
2. Tap the **Share** button (square with up-arrow).
3. Scroll down, tap **Add to Home Screen**, then **Add**.
4. cortexchat is now on your home screen and opens full-screen as an app.

The same Tailscale/HTTPS note as Android applies if you want it working
away from home.

## 5. Models, modes and limits

**Settings → Hardware and performance** shows the detected hardware, how much memory models
may use, and the limits: memory kept free for the operating system, CPU
threads, how many model calls run at once, how long an idle model stays
loaded, and the largest context window. Under each limit the page says
whether cortexchat enforces it or only passes it to Ollama. Leave a field
empty to let the app decide from the hardware.

**Settings → Models** lists installed models with their size, the memory
they need, whether they fit, and measured speed once they have been used.
From there: test, unload from memory, disable, set a context window,
remove (asks first), and download others.

**Modes** (selector next to the message box):

| Mode | What it does |
| --- | --- |
| Auto | Picks a model for each message; smallest that can do the job |
| Fast | Smallest capable model, shortest wait |
| Balanced | A mid-size model for everyday work |
| Deep Think | Strongest model you have, more room to answer, and one check of the draft. Slower. It makes better use of the model you have; it does not make a small model into a large one |
| Coding | Prefers models that are good at code |
| Private offline | Only models running on this computer; hosted models switched off, shown as "Offline" in the message box |

Optional: a llama.cpp server (`llama-server`) can be used next to Ollama by
setting `LLAMACPP_BASE_URL=http://localhost:8080` in `.env`.

### Memory, projects and temporary chats

- **Memory** (sidebar) opens the Memory Center: everything cortexchat
  remembers, where each item came from, and the controls to correct,
  confirm, pin, archive, delete, export and import it. The memory mode
  (on / read-only / off) and automatic learning are set there.
- In a chat, say "Remember that…" or "Jäta meelde, et…" to save
  something, "Update my preference: …" to replace one, "Forget …" /
  "Unusta …" to delete. The line under the message says what was done.
- **Projects** (sidebar) groups conversations and what is remembered
  about a piece of work. The bar above a chat sets its project, "Only
  this project's memory", the memory mode for this conversation and
  "Don't learn from this conversation".
- **Temporary** (sidebar) starts a chat that reads no memory, saves none,
  and is deleted when you end it, when cortexchat restarts, or after a
  day without activity.
- Under a reply, "Memory supplied to this reply" lists what was placed in
  the prompt. It does not claim the model used it.

Details and limits: [MEMORY.md](MEMORY.md).

### Agent tasks

An agent task lets the model work in steps with tools: read and search
files in a folder you approved, propose edits, run checks, use Git.

1. **Agents → Workspaces, permissions and tools**: add the folder the
   work is in (for example `C:\Projects\my-site`). A drive root, your home
   folder, system folders and the cortexchat data folder are refused. Tick
   "read-only" if the task should only look.
2. **Agents**: describe the result you want, pick the workspace and a
   profile (Programmer, Tester, …) and press **Start task**. Or, in a chat, type the
   request and press **Run as agent task**.
3. The task page shows every step as it happens. When the task wants to
   change a file or start a program it stops and shows you exactly what —
   the diff, or the program and its arguments. **Allow once**, allow for
   this task, allow always in this workspace (not offered for high-impact
   actions), or **Deny**. Approving a program runs it under your Windows
   account: it is not sandboxed.
4. **Pause**, **Resume** and **Cancel** are on the task page. If
   cortexchat or the PC stops mid-task, the task is shown as interrupted;
   Resume continues from the stored record and does not repeat a step that
   may have changed something.
5. The result separates **what the tools confirmed** (files changed,
   commands and their exit codes, commits) from **the model's own
   summary**, which is labelled as unverified.

One task runs at a time. Tasks need a local model that is installed; a
larger model generally handles tools better, but none has been measured
yet. Keep the PC awake for a long task — behaviour across Windows sleep
has not been tested.

Details: [AGENTS.md](AGENTS.md), [TOOLS.md](TOOLS.md),
[PERMISSIONS.md](PERMISSIONS.md).

### Checking a real installation

```bash
node scripts/verify-runtime.mjs --app http://localhost:3000   # real model calls, writes cortexchat-verify-report.json
pnpm eval --model <installed model>                           # 34 Estonian and English tasks, writes cortexchat-eval-report.json
pnpm eval --model <model> --judge <a different model>         # a second model scores the open-ended tasks
pnpm bench:memory --all                                       # memory retrieval at 1,000 / 10,000 / 100,000 memories; no model needed
node scripts/verify-runtime.mjs --app http://localhost:3000 --agent   # also runs one small agent task with the real model
pnpm bench:agent                                              # agent safety controls with a scripted model; no model needed
```

`--agent` creates a temporary folder with one small file, asks the
installed model (through the running app) to read it and report a value,
checks the answer against the tool record, and deletes the folder. It
touches nothing else. This is the first real evidence of whether a local
model can drive the tools; until it has been run on your PC, agent tasks
are verified only against a scripted stand-in.

`verify-runtime.mjs` also asks each installed model to extract memories
from a short conversation and checks the result with the app's own
validator. That is the first real evidence of extraction quality; until
it has been run on your PC, automatic learning is verified only against a
scripted stand-in.

On Windows there is also a hardware and benchmark report; see
[`installers/windows/README.md`](../installers/windows/README.md). The
model catalog and its sources are in [MODELS.md](MODELS.md).

## 6. Checking that routing is actually saving you money

- Open **Settings** (bottom of the sidebar): every provider's
  configured/unconfigured status and every model's availability is listed.
- Say "hi" — the badge should show a `tiny · local` model.
- Paste a code snippet with an error — the badge should show a
  `medium · local` model (or an escalation, with the reason, if that tier
  isn't available on your machine).
- Click any badge to see the full routing reasoning for that reply.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| Reply shows "fetch failed" | The routed model's provider is unreachable — usually Ollama isn't running (`ollama serve`) or the model isn't pulled (`ollama pull <id>`). |
| "No configured provider has a model capable of…" | The request classified into a category none of your configured models cover (e.g. image/OCR/audio — not wired up yet, see README Known gaps) — or you have neither Ollama nor any API key set up. |
| Phone can't reach the server | Network access is not enabled in `.env` (`CORTEXCHAT_NETWORK_ACCESS` + `CORTEXCHAT_ACCESS_PASSWORD`), or the OS firewall is blocking port 3000, or phone and server are on different networks. |
| "cortexchat only accepts connections addressed to this computer" | You opened the app by an address other than `localhost` while network access is off. Use `http://localhost:3000`, or enable network access. |
| A long conversation's note says earlier messages were "sent as shortened excerpts" | Normal for a moment: the summary of older messages is built in the background and is used from the next message on. `/api/health` shows the background job counts. |
| A reply is marked "Incomplete" | It was stopped, hit the model's length limit, or the model failed mid-reply. The part that arrived is kept; press Retry to generate it again. |
| Pictures in a reply don't load | Remote images are blocked on purpose so a reply cannot send data to another server. |
| Semantic memory seems dumb | Without an embedding model installed in Ollama (for example `ollama pull embeddinggemma`) or an OpenAI key, memory falls back to keyword matching — Settings → Memory still shows everything stored. |
| "Not enough free memory to run …" | The model needs more memory than the budget allows right now. Close other programs, pick a smaller model, lower its context window in Settings → Models, or lower the memory reserve in Settings → Hardware and performance. |
| A model is shown as "Paused after 2 failures in a row" | It failed twice in a row and is skipped for 10 minutes. Settings → Models → Test shows the error. |
| "… is not this computer" for Ollama | `OLLAMA_BASE_URL` points at another machine. If that machine is yours, add its name to `CORTEXCHAT_TRUSTED_RUNTIME_HOSTS` in `.env`. |
| A model named `…:cloud` is listed but unavailable | It runs on Ollama's servers, not on your PC. Allow it under Settings → Models → Hosted models if you want that; it is never used in Private offline mode. |
