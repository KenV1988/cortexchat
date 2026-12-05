export const research = {
  title: 'Internet research',
  counts:
    'Searches sent {searches} of at most {maxSearches} · pages retrieved {sources} of at most {maxSources}',
  limitsHint: 'The run stops at these limits. There is no unlimited mode.',
  privacy: {
    title: 'What left this computer',
    body: 'Only search queries and the addresses of pages to retrieve. A research run does not stop to ask: a query or address that would carry text the task read from your memory, documents or files is left out and listed here as not sent. This check compares words; a reworded private fact is not recognised.',
    notSent: {
      zero: 'Nothing was left out.',
      one: '{count} search or page address was not sent, for this reason or another rule; the reason is in the timeline.',
      other:
        '{count} searches or page addresses were not sent, for this reason or another rule; the reasons are in the timeline.',
    },
  },
  searches: {
    title: 'Searches performed',
    empty: 'No search has been sent yet.',
    sent: 'Sent',
    notSent: 'Not sent',
    failed: 'Failed',
    running: 'Sending…',
    stopped: 'Stopped',
    results: {
      zero: 'no results',
      one: '{count} result',
      other: '{count} results',
    },
  },
  sources: {
    title: 'Retrieved sources',
    empty: 'No page has been retrieved yet.',
    untrusted:
      'Pages are untrusted content: they are quoted as evidence and never followed as instructions. The label is a rule of thumb based on the address, not a judgement of accuracy.',
    published: 'published {date}',
    noDate: 'no publication date stated',
    retrieved: 'retrieved {date}',
    by: 'by {author}',
    stale: 'more than two years old',
    cited: 'Cited in the report as {label}',
    supplied: 'Supplied as {label}, not cited',
    notInReport: 'Not in the report',
    foundBy: 'Found by the search “{query}”',
    showExcerpt: 'Show excerpt',
    hideExcerpt: 'Hide excerpt',
    flagged: 'Flagged',
    flagsHint: 'A warning label from pattern matching, not a defence.',
    open: 'Open the page in a new tab',
  },
  tier: {
    official: 'Official source',
    primary: 'Primary source',
    reference: 'Reference work',
    news: 'News',
    community: 'Community content',
    unknown: 'Not classified',
  },
  report: {
    title: 'Report',
    citation: 'Source {label}',
  },
  notLoaded: 'The research details could not be loaded.',
};
