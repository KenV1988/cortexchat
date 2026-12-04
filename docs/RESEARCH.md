# Internet research

Searching the web, reading the pages found, and writing an answer with
numbered sources. The code is `packages/research` (search providers, the
safe fetcher, page extraction, the outgoing-text check) and
`apps/web/lib/server/research.ts` (the pipeline, run as an agent task).

Research is the one feature of the app that sends something to the
internet on purpose. It is therefore **off unless three things are true**:

1. a search service is configured (there is no default);
2. internet was switched on for that one task — you confirm it each time;
3. the app is not in local-only or Private offline mode.

If any of these is missing, no request is made.

## Search services

The app does not scrape a search engine's result pages. It uses a service
that offers an API, and only one you configured.

| Service | Setting | Cost and where the query goes |
| --- | --- | --- |
| **SearXNG** — your own instance | `CORTEXCHAT_SEARXNG_URL` | Free software you run yourself. The query goes to your instance, which forwards it to the search engines it is set up to use. The instance must have the JSON format enabled |
| **Brave Search API** | `BRAVE_SEARCH_API_KEY` | A hosted service with its own terms, free tier and prices — check them at the provider. The query goes to Brave |

`CORTEXCHAT_SEARCH_PROVIDER` chooses explicitly: `searxng`, `brave` or
`none`. When it is empty, SearXNG is used if its address is set, otherwise
Brave if its key is set, otherwise research is unavailable.

Neither service is required for anything else in the app. With none
configured, the *Research on the internet* button explains what is missing
and `GET /api/research` reports `available: false` with the reason.

## Starting a research task

In the chat composer: **Research on the internet**. A confirmation shows
which service the search will go to, what will be sent (your question,
turned into search queries), and the limits of the run. *Deep research* is
a choice in the same confirmation.

Through the API: `POST /api/agent/tasks` with `kind: "research"` or
`"deep_research"` and `internet: true`. Without `internet: true` the answer
is 400; in local-only mode it is 409.

The task then appears on the Agents page like any other task, with every
search and every page as a visible step.

## Limits

Fixed in `RESEARCH_LIMITS` (`packages/research/src/search.ts`). A run stops
when it reaches them.

| | Research | Deep research | Ceiling |
| --- | --- | --- | --- |
| Searches | 4 | 12 | 20 |
| Sources read | 6 | 16 | 30 |
| Rounds | 1 | 3 | — |

Also: at most 4 queries per round, 6 results considered per query, 20
results accepted from one search, and 24,000 characters used from one
page. A task may ask for other figures, but never above the ceiling. There
is no unlimited mode.

"Deep" means more searches and follow-up rounds within these limits. It
does not mean a different or more capable model.

## What a run does

1. **Plan.** The model proposes search queries from your question. This is
   one model call.
2. **Check each query before it is sent** — see *What leaves the computer*.
3. **Search.** Results that are not ordinary web addresses, or that point
   at private addresses, are dropped before any request. Duplicates
   (including the same page with tracking parameters) are read once.
4. **Retrieve.** Each page is fetched by the safe fetcher and reduced to
   its text.
5. **Follow-up rounds** (deep research only): the model may ask for
   further queries based on what was found.
6. **Your own documents**, if you gave the task collections: up to 4
   passages are added, marked as private sources.
7. **Write.** The model writes the report from the retrieved text, citing
   `[S1]`, `[S2]`, ….
8. **Validate citations.** `checkCitations` removes any marker that does
   not refer to a retrieved source. A *Sources* list is appended by the
   app: title, address, the publication date the page states (or "no
   publication date stated"), the date it was retrieved, and whether it
   was cited or only supplied.

If nothing could be retrieved, no answer is written: the report says that
the available evidence is insufficient, and the steps show what was
searched and why each page was not read.

A research run does not stop to ask for approval. Anything that would
need it — a query containing your private text, a page the rules refuse —
is **left out and shown as left out**.

The report is the model's text. The app guarantees that every cited source
was really retrieved and what its address and stated dates are. It does
not check that a sentence says what its source says.

## The fetcher

Every page is retrieved through `SafeFetcher`
(`packages/research/src/fetcher.ts`). Nothing else in the app fetches a
web address for research.

**Refused addresses** — checked on the address itself, on every address
its name resolves to, and again on every redirect:

- anything but `http` and `https` (`file:`, `ftp:`, `data:` …);
- loopback, private-network, link-local and cloud-metadata addresses
  (`127.0.0.1`, `10.x`, `192.168.x`, `169.254.169.254` …), in every
  notation;
- names such as `localhost`, `metadata`, and names ending in `.local`,
  `.internal`, `.lan`, `.home`, `.corp`, `.intranet`;
- **the app's own address and the model runtime's address — always**, even
  if listed as an exception.

The connection is made to the address that was checked, so a name cannot
resolve to one thing for the check and another for the request (DNS
rebinding).

`CORTEXCHAT_RESEARCH_ALLOWED_PRIVATE_HOSTS` is the only exception: an
exact `host:port` list of services on your own computer or network whose
*pages* research may read — an internal wiki, for example. Leave it empty
otherwise. Your SearXNG instance does not need to be listed: its address
is something you configured, and search requests go to exactly that
address and nowhere else.

**Limits per request:** 15 seconds; 5 MB after decompression; 5 redirects;
at least 1 second between requests to the same host; 4 requests at a time.
Pages are cached for 10 minutes in memory.

**Behaviour:**

- `robots.txt` is honoured. A disallowed page is not requested.
- The app identifies itself as `cortexchat-research/0.1`.
- No cookies, no credentials, no `Referer`, no sign-in. Pages behind a
  login are not read.
- Only text-like content is accepted: HTML, plain text, Markdown, JSON,
  XML, RSS/Atom, and PDF. A download of anything else is refused.
- **No JavaScript is run.** A page that shows its text only through
  scripts is read without it, which can mean very little text. There is no
  browser behind this.

## Page content is untrusted

A web page can say anything, including instructions addressed to an AI.

- Scripts, styles, frames, forms and hidden elements are removed before
  the text is used; the number of hidden elements removed is reported.
- Page text enters the prompt as numbered evidence under a data heading,
  below the app's own rules, exactly as documents do.
- A research run has no tools except searching and retrieving. A page
  cannot make it read a file, run a program or change a setting, because
  those abilities are not there to be asked for.
- In an ordinary agent task that used the web tools, the task is from then
  on treated as having read outside content: every write and every program
  start needs a fresh approval, and earlier standing grants no longer
  apply ([`PERMISSIONS.md`](PERMISSIONS.md)).
- Passages that look like planted instructions are **flagged** on the
  source. The flag is a warning label made by pattern matching. It is not
  a defence and it misses rewordings; the defences are the points above.

A model can still be misled by a page into writing something false. The
sources list is there so you can check.

## What leaves the computer

Only search queries and the addresses of pages to retrieve. Before either
is sent, `checkOutbound` (`packages/research/src/sanitize.ts`) looks at
the text:

- **Refused outright:** anything that looks like a password, key or token,
  and anything over 400 characters.
- **Private text:** the app keeps a record, in memory and for the length
  of the task, of what the task read from your memory, documents and
  files. A query that repeats a run of that text, or an identifier from
  it, which you did not type yourself in the request, is treated as a
  disclosure. In a research run it is left out and shown; in an agent task
  it becomes a high-impact step that needs your approval of exactly that
  text.

This check compares words. **A private fact the model rewords is not
recognised.** Do not give a research task collections whose content must
not influence what is searched for.

The search service sees your queries and your network address; each
website sees a request from your address. The app adds nothing that
identifies you, but it does not hide you either: there is no proxy or
anonymisation.

## Offline mode

In local-only or Private offline mode ([`SECURITY.md`](SECURITY.md)):

- starting a research task is refused (409) before any request;
- the web tools are denied by the permission engine with the reason
  `offline`;
- `GET /api/research` reports `available: false`.

**This is a rule of the application, not a firewall.** It stops the app's
own research code from making requests. It does not cut the computer off
from the network, and it says nothing about other programs.

## Source labels

Each source gets a label from its address and stated dates
(`packages/research/src/reliability.ts`): *official*, *primary*,
*reference*, *news*, *community* or *unknown*, and *stale* when the page's
own date is more than two years old. A page that states no date is shown
as such; the app never guesses a date from the text.

These labels are a **rule of thumb** used to order sources and to tell the
model which to prefer. They are derived from the kind of address, not from
reading or checking the content. An "official" label does not make a
statement correct, and "community" does not make it wrong.

## Checking without the internet

`node scripts/dev/mock-web.mjs [port]` (default 11998) is a controlled
stand-in for the web on a loopback port: a SearXNG-shaped search answer,
ordinary article pages, a page with planted instructions, a redirect to a
metadata address, a page `robots.txt` disallows, an oversized page, a page
that never finishes and a binary download. It logs every request, so a
test can check exactly what was sent.

To point the app at it:

```
CORTEXCHAT_SEARXNG_URL=http://127.0.0.1:11998
CORTEXCHAT_RESEARCH_ALLOWED_PRIVATE_HOSTS=127.0.0.1:11998
```

It is not a search engine and proves nothing about search quality or about
any real website. Results against it are described that way
([`PHASE5-BENCHMARKS.md`](PHASE5-BENCHMARKS.md)).

## API

| Route | Purpose |
| --- | --- |
| `GET /api/research` | Whether research is available, why not, the configured service, the limits and the fetch rules |
| `POST /api/agent/tasks` | Start a task: `kind: "research" \| "deep_research"`, `internet: true` |
| `GET /api/agent/tasks/<id>/sources` | The run's limits, the number of searches, and every source with address, dates, label and flags |

## Not included

- No default search service and no scraping of search engines.
- No browser: no JavaScript, no sign-in, no forms, no screenshots.
- No fact-checking of what a source says.
- No scheduled or recurring research; a run starts when you start it.
- No verification against the real internet in this repository's tests.
