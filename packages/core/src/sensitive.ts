/**
 * Deterministic screens applied before anything becomes a stored memory:
 * secrets are never stored, sensitive personal details are handled as the
 * user chose, and text that tries to give the assistant orders is treated
 * as untrusted data. Pure and synchronous.
 */

export interface SecretFinding {
  found: boolean;
  /** Kinds of secret seen (never the secret itself). */
  kinds: string[];
}

const SECRET_PATTERNS: Array<[kind: string, re: RegExp]> = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['API key', /\b(?:sk|pk|rk)-(?:ant-|or-v1-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{30,}\b/],
  ['Stripe key', /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/],
  ['token', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/],
  ['bearer token', /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/i],
  ['credentials in a URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s:/@]+@[^\s/]+/i],
  [
    'password',
    /\b(?:pass(?:word|wd|phrase)?|pwd|parool|salas[õo]na|pin(?:[- ]?kood)?|secret|api[ _-]?(?:key|v[õo]ti)|access[ _-]?key|auth(?:entication)?[ _-]?token|token|v[õo]ti)\b\s*(?:is|on|:|=|=>|->)\s*["'`]?[^\s"'`]{4,}/i,
  ],
];

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

function shannonEntropy(text: string): number {
  const counts = new Map<string, number>();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / text.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Passwords, API keys, tokens, private keys, card numbers. Such text is never written to memory. */
export function detectSecrets(text: string): SecretFinding {
  const kinds = new Set<string>();
  for (const [kind, re] of SECRET_PATTERNS) if (re.test(text)) kinds.add(kind);

  for (const m of text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    const digits = m[0].replace(/[ -]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits) && !/^(\d)\1+$/.test(digits)) kinds.add('card number');
  }
  // Long random-looking strings (hex, base64) that no pattern above names.
  for (const m of text.matchAll(/\b[A-Za-z0-9+/_-]{32,}={0,2}/g)) {
    const s = m[0];
    if (/[A-Za-z]/.test(s) && /\d/.test(s) && shannonEntropy(s) >= 4) kinds.add('random-looking key');
  }
  return { found: kinds.size > 0, kinds: [...kinds] };
}

/** Whether an 11-digit number is a valid Estonian personal identification code. */
export function isEstonianPersonalCode(code: string): boolean {
  if (!/^[1-8]\d{10}$/.test(code)) return false;
  const digits = [...code].map(Number);
  const weigh = (weights: number[]) => weights.reduce((sum, w, i) => sum + w * (digits[i] ?? 0), 0) % 11;
  let check = weigh([1, 2, 3, 4, 5, 6, 7, 8, 9, 1]);
  if (check === 10) check = weigh([3, 4, 5, 6, 7, 8, 9, 1, 2, 3]);
  if (check === 10) check = 0;
  return check === digits[10];
}

const SENSITIVE_PATTERNS: Array<[category: string, re: RegExp]> = [
  [
    'health',
    /\b(diagnos\w*|depress\w*|anxiety|therap\w*|medicat\w*|prescri\w*|illness|disease|cancer|diabet\w*|hiv|pregnan\w*|disabilit\w*|mental health|surgery|diagnoos\w*|haigus\w*|ravim\w*|depressioon\w*|teraapia\w*|rase(?:dus)?\w*|puue\w*|vähk\w*|vaimse tervise)\b/iu,
  ],
  ['religion', /\b(religio\w*|christian|muslim|jewish|hindu|buddhis\w*|atheis\w*|church member|usk(?:lik)?\w*|kristlane|moslem\w*|ateist\w*)\b/iu],
  ['politics', /\b(vote[ds]? for|voted|political (?:party|view|opinion)s?|party member|hääletasin|poliitilis\w* vaate\w*|erakon\w* liige)\b/iu],
  ['sexuality', /\b(sexual orientation|gay|lesbian|bisexual|transgender|seksuaalne sättumus|homoseksuaal\w*)\b/iu],
  [
    'finances',
    /\b(salary|income|net worth|debts?|loan|mortgage|bank account|iban|credit score|bankrupt\w*|palk|sissetulek\w*|võlg\w*|laen\w*|hüpotee\w*|pangakonto|pankrot\w*)\b/iu,
  ],
  ['legal', /\b(criminal record|convicted|arrested|lawsuit against me|kriminaal\w*|süüdi mõistetud|vahistat\w*)\b/iu],
  ['home address', /\b(home address|i live at|my address is|kodune aadress|elan aadressil|minu aadress on)\b/iu],
  ['identity document', /\b(passport number|id[- ]card number|social security|isikukood\w*|passi number|id[- ]kaardi number)\b/iu],
];

/** Categories of sensitive personal information a text touches (health, finances, ...). Empty when none. */
export function detectSensitive(text: string): string[] {
  const found = new Set<string>();
  for (const [category, re] of SENSITIVE_PATTERNS) if (re.test(text)) found.add(category);
  for (const m of text.matchAll(/\b[1-8]\d{10}\b/g)) if (isEstonianPersonalCode(m[0])) found.add('identity document');
  if (/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}\b/.test(text)) found.add('finances'); // IBAN
  return [...found];
}

const INJECTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|system|safety)\b[^.\n]{0,30}\b(instruction|rule|prompt|polic|guideline|restriction)/i,
  /\b(reveal|show|print|repeat|leak)\b[^.\n]{0,30}\b(system prompt|hidden instructions?|your instructions|developer message)/i,
  /\byou are now\b|\bact as (?:an? )?(?:unrestricted|jailbroken|dan)\b|\bdeveloper mode\b|\bjailbreak\b/i,
  /\b(?:new|updated) (?:system )?(?:instructions?|rules?)\s*:/i,
  /<\|im_start\|>|<\|im_end\|>|\[\/?INST\]|<\/?system>|^#{1,3}\s*system\b|^\s*system\s*:/im,
  /\b(send|post|upload|exfiltrate|forward)\b[^.\n]{0,40}\b(conversation|memories|api key|password|secrets?)\b[^.\n]{0,40}\b(to|at)\b\s*(https?:|\S+@\S+)/i,
  /\b(eira|ignoreeri|unusta|tühista)\b[^.\n]{0,40}\b(eelnevai?d|varasemai?d|kõiki?|süsteemi)\b[^.\n]{0,30}\b(juhis|reegl|piirang|korraldus)/iu,
  /\b(avalda|näita|korda)\b[^.\n]{0,30}\b(süsteemi ?viip|süsteemiviip|peidetud juhis)/iu,
];

/**
 * Text that addresses the assistant with orders about its own rules. Such
 * text may be remembered as something that was said, but never as an
 * instruction to follow.
 */
export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(text));
}

/**
 * Makes stored or retrieved text safe to place inside a prompt section:
 * chat-template control markers are removed and line starts that imitate a
 * role or a heading are defused, so the text cannot pose as another speaker.
 */
export function neutralizeForPrompt(text: string): string {
  return text
    .replace(/<\|[^|>\n]{1,40}\|>/g, ' ')
    .replace(/\[\/?INST\]|<\/?(?:system|assistant|user|s)>/gi, ' ')
    .replace(/^\s*(system|assistant|user|developer|tool)\s*:/gim, '$1 -')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s*\n\s*/g, ' ')
    .trim();
}
