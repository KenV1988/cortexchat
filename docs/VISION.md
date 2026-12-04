# Pictures and vision

What happens when you give the assistant a picture, and how to tell
whether the model actually looked at it.

## Attaching a picture

In the composer: the attach button, dragging a file onto it, or pasting a
screenshot. Up to 10 files per message. Accepted image formats are PNG,
JPEG, WebP, TIFF, GIF and AVIF, up to 20 MB and 50 million pixels (less on
a computer with little memory — see [`DOCUMENTS.md`](DOCUMENTS.md)). For a
multi-page TIFF or an animated GIF only the first page or frame is used.

A picture is stored and processed on this computer like any attachment:

- it is re-encoded, which drops embedded metadata such as camera details
  and GPS position from the copy the model receives;
- it is scaled so that its longest edge is at most 2,000 pixels;
- a small thumbnail is made for the chat;
- its text is recognised by OCR (Estonian and English), marked as OCR.

## Two different things: seeing and reading

| | What reaches the model | When |
| --- | --- | --- |
| **Seen by the model** | The picture itself | The reply comes from a model that accepts pictures |
| **OCR text only** | The text recognised in the picture, as a document excerpt marked OCR | Any other model |

These are not equivalent. OCR gives the letters it could recognise in
print. It says nothing about a chart's shape, a photo's content, a
diagram's arrows, colours, layout or handwriting.

The reply states which of the two happened: a line under the reply says
either that the picture was seen by the model, or that the model could not
see it and only recognised text was supplied. This comes from what the app
actually sent (`context.documents.images.seenByModel` in the reply's
metadata), not from what the model says about itself.

## How a model is chosen

A turn with a picture adds a *requirement* to routing
(`RouteOptions.requirement` in `packages/core`): among the models the
router may use, prefer one that accepts pictures. A model accepts pictures
when both hold:

1. the model reports the vision capability — for a local model this is
   read live from Ollama, not from a list of names in the code;
2. the adapter that talks to it can pass pictures.

**Only the Ollama adapter passes pictures today.** The llama.cpp, OpenAI,
Anthropic and OpenRouter adapters send text only, so a model reached
through them is treated as unable to see, whatever the model itself could
do.

No model names are hard-coded. Any vision-capable model you have installed
in Ollama is used. To see which of your models qualify: Settings → Models,
or `GET /api/models`.

### When no installed model accepts pictures

The turn is not refused and nothing is downloaded. The reply comes from
the model the router would otherwise choose, and that model is told, in
the app's own rules, that it cannot see pictures and has at most the
recognised text. The reply is marked accordingly.

If the picture has no recognisable text — a photo, a drawing — such a model
has nothing to go on. It is instructed to say plainly that it cannot see
the picture and not to describe its appearance; whether it follows that is
up to the model, which is why the line under the reply comes from the app.

**The app never downloads a vision model by itself.** Installing one is a
download you confirm on Settings → Models, with its size shown.

## Cost in the context window

Each picture the model sees is counted as 800 tokens of the context
window. That is a fixed allowance used for budgeting, not a measurement of
what a particular model spends.

## Privacy

- With a local model the picture does not leave the computer.
- Pictures are passed only by the Ollama adapter. A model that Ollama
  itself forwards to a cloud service is a hosted model under this app's
  rules: off until you allow it, never used in local-only or Private
  offline mode, and its replies are marked as cloud
  ([`MODELS.md`](MODELS.md)).
- A picture in a temporary chat is removed when the chat ends.

## What is not claimed

- **No handwriting recognition.**
- **No statement about how well a model understands a picture.** That
  depends on the model you installed. The end-to-end check in this
  repository uses a stand-in runtime that only confirms a picture arrived;
  it is not evidence about any model
  ([`PHASE5-BENCHMARKS.md`](PHASE5-BENCHMARKS.md)).
- **No video, no audio, no camera capture.**
- **No image generation** ([`ARTIFACTS.md`](ARTIFACTS.md)).
- Charts and diagrams the app *creates* are drawn by the app itself, not
  by a model.
