/**
 * JavaScript's `\b` and `\w` know only ASCII letters, so `\bära` never
 * matches at the start of a text and `\w*` stops at "õ". Estonian needs the
 * Unicode versions. `uw` rewrites a pattern written with `\b` and `\w` into
 * one that treats every letter and digit as part of a word.
 */
const WORD = '[\\p{L}\\p{N}_]';
const BOUNDARY = `(?:(?<!${WORD})(?=${WORD})|(?<=${WORD})(?!${WORD}))`;

export function uw(pattern: RegExp): RegExp {
  const input = pattern.source;
  let source = '';
  let inClass = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch === '\\') {
      const next = input[i + 1] ?? '';
      i++;
      // Inside a character class \w contributes its members; \b there means backspace and is left alone.
      if (next === 'w') source += inClass ? '\\p{L}\\p{N}_' : WORD;
      else if (next === 'b' && !inClass) source += BOUNDARY;
      else source += ch + next;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    source += ch;
  }
  return new RegExp(source, pattern.flags.includes('u') ? pattern.flags : `${pattern.flags}u`);
}
