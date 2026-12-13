# ADR 0004: Local image generation through stable-diffusion.cpp; no video generation

## Status

Accepted by the owner on 2026-12-13 (plan and rule change). Step 1 is
built: the sd-server provider (`packages/providers/src/sdcpp.ts`) and a
stand-in server (`scripts/dev/mock-sdserver.mjs`), tested only against
mocked HTTP and that stand-in. It is not connected to the application,
and nothing has been run against a real sd-server or measured.

Step 2 is built: memory estimates for picture models
(`packages/system/src/imageFit.ts`, not measured), the resource guard
`prepareImageCall` and the generation sequence `runImageGeneration`
(scheduler slot at `agent` priority, guard, provider).

Step 3 is built: pictures in the artifact store (`storePicture`, reopened
with sharp and size-checked; `recordPictureFailure`), the durable job
`generate_image` (seed fixed when queued; the picture carries the job's
id, so an interrupted job never makes it twice; failures a retry cannot
fix are recorded at once), `POST /api/images` (202, refuses temporary
conversations) and `GET /api/images/<id>`. Tested end to end against the
stand-in only.

Step 4 (interface) is built: "Create a picture" on the Files page, shown
only when the generator answers that it can run, and a picture view with
its description, model, origin and seed and "Make another". Checked in a
browser against the stand-ins in English and Estonian. Installing
sd-server and a model from the app is not built.

**Real-runtime check 2026-12-13** (`pnpm verify:image --app`, owner's
PC: GTX 1650 Ti 4 GB, 32 GB RAM, Windows 11): stable-diffusion.cpp
`master-1239-786ac39` Vulkan build, SD 1.5 Q8_0 GGUF (1682 MB,
SHA-256 checked). Ran on the NVIDIA card (Vulkan1). 512×512, 20 steps:
first picture 65.9 s including warm-up, then 23.5 s; same seed gave
identical bytes; through the app (POST /api/images, job, store,
download) 28.3 s from request to stored picture; one picture also made
from the Files page. One computer, one model: not a measurement of any
other hardware or model, and picture quality was looked at, not scored.

The provider uses the A1111-compatible routes (`GET /sdapi/v1/sd-models`,
`POST /sdapi/v1/txt2img`) because the OpenAI-compatible route takes no
seed. It needs `CORTEXCHAT_SDSERVER_URL`, or the app-managed mode below; no port is probed by default,
because sd-server's default port 1234 is also LM Studio's.

## Context

The owner asked for picture and video generation. The standing rules
(`CLAUDE.md`) require local-first operation, no mandatory paid service,
adapting to the detected hardware, no download without confirmation, and
no simulated capability. `packages/core/src/imageGeneration.ts` already
defines `ImageGenerationProvider`; nothing implements it.

The owner's PC (read on 2026-12-13): NVIDIA GeForce GTX 1650 Ti with
4 GB of video memory, 32 GB RAM, Intel Core i7-10750H. The chat models
(`qwen3.5:4b`, `gemma4:12b`) already use that video memory.

Options looked at on 2026-12-13 (from public sources, not tested here):

- **stable-diffusion.cpp (`sd-server`)** — C/C++, MIT licence, built on
  ggml like llama.cpp; Windows binaries for CUDA 12 and CPU; GGUF
  quantised models; supports SD 1.5, SDXL, FLUX, Z-Image, Qwen-Image;
  actively maintained. The project warns that its API and options change
  often.
- **Ollama image generation** — experimental, macOS only since January
  2026; Windows and Linux "coming soon" and not shipped as of late 2026.
- **ComfyUI, Stable Diffusion WebUI** — Python and PyTorch with several
  gigabytes of dependencies; hard to install and maintain from a
  one-click installer; GTX 16xx cards have known half-precision problems
  under PyTorch.
- **Video models** (Wan 2.2, LTX-2) — public guides put the floor at 6–8
  GB of video memory with 32–64 GB RAM and heavy offloading, for clips of
  a few seconds that take tens of minutes. Not usable on 4 GB or without
  a GPU.

## Decision

1. Pictures only. **Video generation is not built** and the app does not
   imply it.
2. The first provider talks to stable-diffusion.cpp's `sd-server` on a
   loopback (or `CORTEXCHAT_TRUSTED_RUNTIME_HOSTS`) address, behind
   `ImageGenerationProvider`. The `sd-server` version is pinned and its
   API is checked at start-up; an unknown API makes the provider
   unavailable with a reason, not a guess.
3. A runtime-control module like the Ollama one: is it installed, is it
   running, which model is loaded. Started with an argument array through
   `runProcess`.
4. Diffusion models get a fit verdict from `packages/system` (GPU, CPU
   only, does not fit). Small GGUF models first (SD 1.5 class; Z-Image-Turbo
   or FLUX.2 klein if they fit). Catalog entries carry `source`,
   `verified_at` and licence; models under non-commercial licences are not
   offered by default.
5. Each generation is a durable job, through `getScheduler()` and
   `prepareCall()`; when video memory is short, the chat model is unloaded
   first or the picture runs on the CPU, and the user is told which.
6. Results are stored in the artifacts store as a new `image/png`
   version, reopened and checked (real PNG, reported size) before they are
   offered, with prompt, `provider:model`, seed and local/cloud.
7. The interface (English and Estonian) shows a control only when
   `availability()` is true; `GET /api/system` reports the real state.
8. A hosted provider is not part of this work. If added later it is
   opt-in, marked cloud and off when `isLocalOnly()`.

## Consequences

- `CLAUDE.md` replaces "Image generation does not exist" with the rules
  above and adds "Video generation does not exist".
- New tests run against a stand-in `sd-server`; those results are marked
  `mock: true` and are not evidence about a model. The feature is **done**
  only after a real-runtime check on the owner's PC, with times measured,
  after the owner confirms each download.
- Pictures on a 4 GB card will be small and slow; that is stated, not
  hidden.
- If Ollama ships image generation on Windows, it can become a second
  provider behind the same interface.

**App-managed sd-server, 2026-12-13:** with `CORTEXCHAT_SDSERVER_EXE`
and `CORTEXCHAT_SDSERVER_MODEL` (full paths to files the user already
has) the app starts sd-server when a picture is asked for: an argument
array, no shell, `127.0.0.1` on a port the OS hands out, downloads off.
It stops after `CORTEXCHAT_SDSERVER_IDLE_MINUTES` idle (default 10) so the
video memory goes back to the chat model, and when the app exits normally.
`CORTEXCHAT_SDSERVER_URL` (a server the user runs) wins over it. Checked on
the owner's PC: started on demand, listened on 127.0.0.1 only, picture in
30.9 s including start-up, stopped after one idle minute, nothing left
after the dev app was stopped. The desktop shell's quit (IPC shutdown,
then `process.exit`, else `taskkill /T` after 5 s) ends sd-server with
the backend; tested by a process that exits the same way, not yet in a
built desktop app. After a hard kill of the app, the sd-server it left is
stopped at the next start, only if the recorded process id still names
that program started at that time (`sd-server.json` in the data folder).
