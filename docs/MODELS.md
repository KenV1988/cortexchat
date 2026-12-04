# Local models: catalog, sources and how to check them

Checked on **2026-12-04**. Model libraries change quickly — treat this page
as a dated snapshot and re-check before relying on a figure.

## What is verified and what is not

| Kind of fact | Status |
| --- | --- |
| Ollama API behaviour (`/api/tags`, `/api/show`, `/api/ps`, `/api/chat`, `/api/pull`, `/api/embed`, `keep_alive`, `num_ctx`, error texts, cloud-model markers) | Read first-hand in the official source and documentation repository, `github.com/ollama/ollama` at commit `e0e7301` (2026-12-03) |
| llama.cpp server endpoints | Read first-hand in `github.com/ggml-org/llama.cpp` (`tools/server/README.md`) |
| Model sizes, context lengths, capability badges, licences in the catalog | **Not read first-hand.** `ollama.com` was not reachable from the build environment; the figures come from search-result snippets of the `ollama.com/library` pages. Snippets of different ages sometimes disagreed |
| Memory a model needs | **Estimate** (file size + context cache + overhead), replaced by the measured figure after the model has run once on your computer |
| Speed (tokens per second, time to first token) | **Not measured.** No real model has been run in the build environment |
| Estonian quality of any model | **Not measured.** No model card read names Estonian |
| `suitability` values in `config/models.yaml` | Editorial ordering for recommendations, not a benchmark |

So: the catalog is a reasonable starting list, not a tested ranking. What
your computer actually has installed is read live from Ollama and always
wins over the catalog.

## The catalog (`config/models.yaml`)

Sizes are download sizes of the default tag as reported in the snippets.

| Model | Download | Parameters | Reported features | Licence (as reported) |
| --- | --- | --- | --- | --- |
| `llama3.2:1b` | 1.3 GB | 1B | tools | not checked |
| `qwen3.5:0.8b` | 1.3 GB | 0.8B | tools, vision, thinking | Apache 2.0 (family) |
| `qwen3.5:4b` | 4.0 GB | 4B | tools, vision, thinking | Apache 2.0 |
| `qwen2.5-coder:7b` | 4.7 GB | 7B | tools | not checked |
| `qwen3.5:9b` | 7.6 GB | 8.95B | tools, vision, thinking | Apache 2.0 (family) |
| `gemma4:12b` | 8.0 GB | 11.9B | tools, vision, thinking | Apache 2.0 |
| `gpt-oss:20b` | 14 GB | 20.9B | tools, thinking | Apache 2.0 |
| `qwen3.8:27b` | 18 GB | 27.3B | tools, vision, thinking | Apache 2.0 |
| `qwen3-coder:30b` | 19 GB | 30.5B | tools | Apache 2.0 |

`qwen2.5:0.5b`, `llama3.1:8b` and `qwen2.5:14b` remain listed without a
size because earlier installs may have them; they are used when installed
but are not recommended for download.

Embedding models (for memory search) are not in the catalog. Any embedding
model installed in Ollama is used automatically, in this order of
preference: `embeddinggemma`, `qwen3-embedding`, `bge-m3`,
`snowflake-arctic-embed2`, `nomic-embed-text`, `mxbai-embed-large`,
`all-minilm`. `OLLAMA_EMBEDDING_MODEL` forces one.

## How a recommendation is made

1. Hardware is detected (RAM, free RAM, GPU and its memory).
2. A memory budget is computed: total minus the reserve for Windows and
   your other programs.
3. For each catalog model the needed memory is estimated at an 8k context
   and compared with the budget: fits on the GPU, fits split between GPU
   and CPU, fits in RAM only, tight, or does not fit.
4. Up to three are suggested: the most capable that fits, a lighter and
   faster one, and a programming model when one fits.

Rough guide derived from the same estimates (not measured):

| Computer | Likely first suggestion |
| --- | --- |
| 8 GB RAM, no GPU | `qwen3.5:4b` (tight) or `qwen3.5:0.8b` |
| 16 GB RAM, no or integrated GPU | `qwen3.5:9b` |
| 8 GB video memory | `qwen3.5:9b` (may partly run on the CPU) or `qwen3.5:4b` |
| 12–16 GB video memory | `gemma4:12b`; `gpt-oss:20b` at 16 GB |
| 24 GB+ video memory | `qwen3.8:27b`; `qwen3-coder:30b` for code |

The setup page (`/setup`) shows the real suggestion for your machine.
Nothing is downloaded until you confirm it, with the size shown.

## Estonian

No model in the official Ollama library was found whose model card names
Estonian. Qwen 3.5+ claims "201 languages and dialects" and Gemma 4 "140+
languages" without listing them. Two Estonian-oriented models exist outside
the official library — EuroLLM-9B-Instruct and TartuNLP's
Llama-3.1-EstLLM-8B — but only as community uploads or Hugging Face files;
neither was verified here.

The practical answer is to measure: `pnpm eval --model <name> --category
estonian` runs the Estonian tasks of the built-in evaluation set against a
model you have installed.

## Cloud-backed models inside Ollama

Ollama can list models that run on Ollama's servers rather than on your
computer (names ending in `:cloud` or `-cloud`, or carrying a
`remote_host`). cortexchat treats these as **hosted, not local**: they are
never used in Private offline mode or with `CORTEXCHAT_LOCAL_ONLY`, and are
not used at all until you switch each one on in Settings → Models. The
Docker setup starts Ollama with `OLLAMA_NO_CLOUD=1`.

## Re-checking an entry

On a computer with Ollama:

```
ollama show qwen3.5:4b
```

prints the real parameter count, quantization, context length, capabilities
and licence of what was downloaded. The library page
(`https://ollama.com/library/<name>`) shows the download size before you
pull. Update `config/models.yaml` (and its `verified_at`) if a figure
differs. A measured report from your own computer comes from:

```
powershell -NoProfile -ExecutionPolicy Bypass -File installers\windows\cortexchat-diagnostics.ps1
```

## Sources

Read first-hand:

- https://github.com/ollama/ollama — `docs/openapi.yaml`, `docs/api.md`,
  `docs/faq.mdx`, `docs/windows.mdx`, `docs/gpu.mdx`,
  `docs/capabilities/*.mdx`, `api/types.go`, `envconfig/config.go`,
  `server/model_recommendations.go`
- https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md
- https://github.com/QwenLM/Qwen3.8 and https://github.com/QwenLM/Qwen3 (READMEs)
- https://github.com/openai/gpt-oss (README)
- https://github.com/google-deepmind/gemma (README)

Seen only as search-result snippets (pages not opened):

- https://ollama.com/library/qwen3.5, `/qwen3.8`, `/gemma4`, `/gpt-oss`,
  `/qwen3-coder`, `/qwen2.5-coder`, `/llama3.2` and the embedding model pages
- https://huggingface.co/utter-project/EuroLLM-9B-Instruct
- https://huggingface.co/tartuNLP/Llama-3.1-EstLLM-8B-Instruct-0825
