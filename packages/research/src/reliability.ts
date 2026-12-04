/**
 * Sorts a source into a broad class from its address, by rules that are
 * listed in the result. This orders sources and tells the reader what kind
 * of site each is. It does not establish that a source is right.
 */

export type SourceTier = 'official' | 'primary' | 'reference' | 'news' | 'community' | 'unknown';

export interface SourceInfo {
  url: string;
  title?: string;
  publishedAt?: string;
  modifiedAt?: string;
  retrievedAt?: string;
}

export interface SourceRating {
  tier: SourceTier;
  reasons: string[];
  /** Days since the page's own latest stated date (modified, else published). Absent when the page states none. */
  ageDays?: number;
  /** True when that date is older than the staleness limit. Never set from the retrieval time. */
  stale?: boolean;
}

const EE_STATE = ['riigiteataja.ee', 'eesti.ee', 'emta.ee', 'stat.ee', 'riik.ee', 'valitsus.ee', 'riigikogu.ee', 'president.ee', 'rik.ee', 'ria.ee', 'politsei.ee', 'tootukassa.ee', 'sotsiaalkindlustusamet.ee', 'terviseamet.ee', 'ttja.ee', 'mnt.ee', 'transpordiamet.ee', 'kohus.ee', 'eestipank.ee', 'fi.ee', 'aki.ee', 'ehr.ee', 'mkm.ee', 'fin.ee', 'hm.ee', 'just.ee', 'envir.ee', 'agri.ee', 'kul.ee', 'sm.ee', 'vm.ee', 'kaitseministeerium.ee', 'siseministeerium.ee'];
const INTERGOV = ['europa.eu', 'un.org', 'who.int', 'oecd.org', 'imf.org', 'worldbank.org', 'wto.org', 'nato.int', 'coe.int', 'ecb.europa.eu', 'efta.int'];
const STANDARDS = ['iso.org', 'ietf.org', 'rfc-editor.org', 'w3.org', 'whatwg.org', 'ecma-international.org', 'ieee.org', 'iec.ch', 'itu.int', 'nist.gov', 'cen.eu', 'evs.ee', 'unicode.org', 'oasis-open.org', 'khronos.org'];
const VENDOR_DOCS = ['learn.microsoft.com', 'support.microsoft.com', 'developer.mozilla.org', 'developer.apple.com', 'developer.android.com', 'cloud.google.com', 'docs.aws.amazon.com', 'nodejs.org', 'python.org', 'docs.python.org', 'php.net', 'postgresql.org', 'sqlite.org', 'git-scm.com', 'kernel.org', 'wordpress.org', 'developer.wordpress.org', 'woocommerce.com', 'reactjs.org', 'react.dev', 'nextjs.org', 'typescriptlang.org', 'rust-lang.org', 'go.dev', 'ollama.com', 'docs.docker.com', 'kubernetes.io', 'tailwindcss.com', 'fastapi.tiangolo.com'];
const PEER_REVIEW = ['doi.org', 'pubmed.ncbi.nlm.nih.gov', 'ncbi.nlm.nih.gov', 'nature.com', 'science.org', 'sciencedirect.com', 'springer.com', 'link.springer.com', 'wiley.com', 'onlinelibrary.wiley.com', 'acm.org', 'dl.acm.org', 'ieeexplore.ieee.org', 'jstor.org', 'plos.org', 'journals.plos.org', 'cell.com', 'thelancet.com', 'bmj.com', 'nejm.org', 'cochranelibrary.com'];
const PREPRINT = ['arxiv.org', 'biorxiv.org', 'medrxiv.org', 'ssrn.com', 'osf.io', 'zenodo.org', 'researchgate.net'];
const REFERENCE = ['wikipedia.org', 'britannica.com', 'wiktionary.org', 'wikidata.org', 'sonaveeb.ee', 'eki.ee', 'entsyklopeedia.ee'];
const NEWS = ['reuters.com', 'apnews.com', 'bbc.com', 'bbc.co.uk', 'err.ee', 'postimees.ee', 'delfi.ee', 'aripaev.ee', 'ohtuleht.ee', 'nytimes.com', 'theguardian.com', 'ft.com', 'economist.com', 'bloomberg.com', 'wsj.com', 'washingtonpost.com', 'dw.com', 'politico.eu', 'euractiv.com', 'arstechnica.com', 'theverge.com', 'techcrunch.com', 'wired.com', 'yle.fi'];
const COMMUNITY = ['reddit.com', 'stackoverflow.com', 'stackexchange.com', 'superuser.com', 'serverfault.com', 'askubuntu.com', 'quora.com', 'medium.com', 'dev.to', 'hashnode.dev', 'substack.com', 'facebook.com', 'x.com', 'twitter.com', 'instagram.com', 'tiktok.com', 'youtube.com', 'linkedin.com', 'pinterest.com', 'tumblr.com', 'blogspot.com', 'wordpress.com', 'news.ycombinator.com', 'discord.com', 'telegram.org', 't.me', 'vk.com', 'mastodon.social', 'threads.net', 'hackernoon.com', 'foorum.hinnavaatlus.ee', 'perekool.ee', 'buduaar.ee'];

const onDomain = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);
const anyDomain = (host: string, list: string[]): string | undefined => list.find((d) => onDomain(host, d));

/** How old (in days) a page's own latest stated date may be before it is called stale. */
export const DEFAULT_STALE_DAYS = 730;

export function rateSource(source: SourceInfo, options: { now?: number; staleDays?: number } = {}): SourceRating {
  const reasons: string[] = [];
  let tier: SourceTier = 'unknown';
  let host = '';
  let path = '';
  try {
    const u = new URL(source.url);
    host = u.hostname.toLowerCase().replace(/^www\./, '');
    path = u.pathname.toLowerCase();
  } catch {
    reasons.push('the address could not be read');
  }

  if (host) {
    let m: string | undefined;
    if (/(^|\.)gov$/.test(host) || /(^|\.)gov\.[a-z]{2,3}$/.test(host) || /(^|\.)gouv\.[a-z]{2}$/.test(host) || /(^|\.)mil$/.test(host)) {
      tier = 'official';
      reasons.push('government domain');
    } else if ((m = anyDomain(host, EE_STATE))) {
      tier = 'official';
      reasons.push(`Estonian state site (${m})`);
    } else if ((m = anyDomain(host, INTERGOV))) {
      tier = 'official';
      reasons.push(`intergovernmental organisation (${m})`);
    } else if ((m = anyDomain(host, STANDARDS))) {
      tier = 'official';
      reasons.push(`standards body (${m})`);
    } else if ((m = anyDomain(host, PREPRINT))) {
      tier = 'primary';
      reasons.push(`research repository (${m}): may be a preprint that was not peer reviewed`);
    } else if ((m = anyDomain(host, PEER_REVIEW))) {
      tier = 'primary';
      reasons.push(`scholarly publisher or index (${m})`);
    } else if ((m = anyDomain(host, COMMUNITY))) {
      tier = 'community';
      reasons.push(`user-contributed or social site (${m})`);
    } else if ((m = anyDomain(host, VENDOR_DOCS))) {
      tier = 'primary';
      reasons.push(`documentation published by the maker (${m})`);
    } else if (/^(docs?|developer|developers|dev|learn|support|help|manual|api|kb)\./.test(host)) {
      tier = 'primary';
      reasons.push('documentation host of the site owner (by its name; not verified)');
    } else if (/(^|\.)edu$/.test(host) || /\.edu\.[a-z]{2,3}$/.test(host) || /\.ac\.[a-z]{2,3}$/.test(host) || onDomain(host, 'ut.ee') || onDomain(host, 'taltech.ee') || onDomain(host, 'tlu.ee') || onDomain(host, 'emu.ee')) {
      tier = 'primary';
      reasons.push('university or academic domain');
    } else if ((m = anyDomain(host, REFERENCE))) {
      tier = 'reference';
      reasons.push(`reference work (${m})`);
    } else if ((m = anyDomain(host, NEWS))) {
      tier = 'news';
      reasons.push(`news organisation (${m})`);
    } else if (/^(forum|foorum|community|discuss|answers|blog)\./.test(host) || /\/(forum|foorum|community|thread|threads)\//.test(path)) {
      tier = 'community';
      reasons.push('forum or blog (by its address)');
    } else if (onDomain(host, 'github.com') || onDomain(host, 'gitlab.com')) {
      tier = 'primary';
      reasons.push('source code repository: primary for the project it hosts, not reviewed otherwise');
    } else {
      reasons.push('no rule matched this site');
    }
    if (tier !== 'community' && tier !== 'unknown' && /\/(docs?|documentation|manual|reference|api)\//.test(path)) reasons.push('documentation section');
  }

  const rating: SourceRating = { tier, reasons };
  const stated = source.modifiedAt ?? source.publishedAt;
  if (stated) {
    const t = Date.parse(stated.length === 7 ? `${stated}-01` : stated);
    if (!Number.isNaN(t)) {
      const now = options.now ?? Date.now();
      const ageDays = Math.max(0, Math.floor((now - t) / 86_400_000));
      rating.ageDays = ageDays;
      rating.stale = ageDays > (options.staleDays ?? DEFAULT_STALE_DAYS);
      if (rating.stale) reasons.push(`the page's latest stated date is ${ageDays} days old`);
    }
  } else {
    reasons.push('the page states no publication or update date');
  }
  return rating;
}

const TIER_ORDER: Record<SourceTier, number> = { official: 0, primary: 1, reference: 2, news: 3, unknown: 4, community: 5 };

/** Sort key: lower is preferred. Tier first, then stated freshness. */
export function sourceRank(rating: SourceRating): number {
  return TIER_ORDER[rating.tier] * 10 + (rating.stale ? 5 : 0) + (rating.ageDays === undefined ? 2 : 0);
}

const day = (iso: string): string => iso.slice(0, 10);

/**
 * States what is known about a source's dates without merging them:
 * publication, update and retrieval are three different things, and
 * retrieval today says nothing about how current the content is.
 */
export function describeDates(source: SourceInfo, options: { now?: number } = {}): string {
  const parts: string[] = [];
  if (source.publishedAt) parts.push(`published ${day(source.publishedAt)}`);
  if (source.modifiedAt && (!source.publishedAt || day(source.modifiedAt) !== day(source.publishedAt))) parts.push(`updated ${day(source.modifiedAt)}`);
  if (!source.publishedAt && !source.modifiedAt) parts.push('no publication date stated on the page');
  if (source.retrievedAt) {
    const today = new Date(options.now ?? Date.now()).toISOString().slice(0, 10);
    parts.push(day(source.retrievedAt) === today ? 'retrieved today' : `retrieved ${day(source.retrievedAt)}`);
  }
  return parts.join(', ');
}
