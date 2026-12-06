import { describe, expect, it } from 'vitest';
import { detectLanguage } from '../language.js';
import { checkReplyLanguage, greetingLanguage, languageRequest, replyLanguageInstruction, resolveReplyLanguage } from '../replyLanguage.js';

const ESTONIAN_SHORT = ['tere', 'hei', 'tsau', 'hommikust', 'tere hommikust', 'tere õhtust', 'aitäh', 'palun', 'jah', 'ei', 'kuidas läheb?', 'mis sa arvad?', 'aita mind', 'jätkame'];
const ENGLISH_SHORT = ['hi', 'hello', 'hey', 'good morning', 'thank you', 'yes', 'no', 'help me', 'continue'];

describe('short messages (regression: "tere" was answered in Dutch)', () => {
  it.each(ESTONIAN_SHORT)('"%s" is Estonian, on its own and as the start of a conversation', (text) => {
    expect(detectLanguage(text).language).toBe('et');
    expect(resolveReplyLanguage({ latest: text, fallback: 'en' }).language).toBe('et');
  });

  it.each(ENGLISH_SHORT)('"%s" is English, on its own and as the start of a conversation', (text) => {
    expect(detectLanguage(text).language).toBe('en');
    expect(resolveReplyLanguage({ latest: text, fallback: 'et' }).language).toBe('en');
  });

  it('the instruction for "tere" names Estonian explicitly and says it is a greeting', () => {
    const resolved = resolveReplyLanguage({ latest: 'tere' });
    expect(resolved).toMatchObject({ language: 'et', reason: 'detected', greeting: true });
    const rule = replyLanguageInstruction(resolved);
    expect(rule).toMatch(/Reply language: Estonian/);
    expect(rule).toMatch(/"tere"/);
    expect(rule).toMatch(/greeting/);
  });

  it('greetings with punctuation and capitals', () => {
    expect(greetingLanguage('Tere!')).toBe('et');
    expect(greetingLanguage('Tere hommikust :)')).toBe('et');
    expect(greetingLanguage('Hello there!')).toBe('en');
    expect(greetingLanguage('tere, kuidas läheb?')).toBeNull();
  });
});

describe('continuity', () => {
  const estonian = ['Tere, ma tahan seadistada oma kodulehe serverit.', 'Kas see töötab ka Windowsis?'];
  const english = ['I want to set up the web server for my home page.', 'Does that also work on Windows?'];

  it('a short or ambiguous message keeps the established language', () => {
    for (const short of ['ok', 'yes', 'continue', 'help', 'thanks', '42', 'npm run build']) {
      expect(resolveReplyLanguage({ latest: short, earlier: estonian })).toMatchObject({ language: 'et', reason: 'conversation' });
    }
    for (const short of ['jah', 'ei', 'aitäh', 'jätka', 'okei']) {
      expect(resolveReplyLanguage({ latest: short, earlier: english })).toMatchObject({ language: 'en', reason: 'conversation' });
    }
  });

  it('technical terms, commands and code do not move an Estonian conversation to English', () => {
    for (const latest of [
      'kuidas ma käivitan pnpm --filter @cortexchat/web dev käsu?',
      'Docker Compose ja Nginx reverse proxy, kas see sobib?',
      '```ts\nconst server = createServer((req, res) => res.end("hello"));\n```',
      'git rebase --onto main feature/login',
      'vaata https://example.com/docs/getting-started palun',
    ]) {
      expect(resolveReplyLanguage({ latest, earlier: estonian }).language).toBe('et');
    }
  });

  it('a clear sentence in the other language switches', () => {
    expect(resolveReplyLanguage({ latest: 'Can you show me the docker compose file for this?', earlier: estonian })).toMatchObject({ language: 'en', reason: 'detected' });
    expect(resolveReplyLanguage({ latest: 'Kas sa saad mulle seda faili näidata?', earlier: english })).toMatchObject({ language: 'et', reason: 'detected' });
  });

  it('a greeting in the other language switches', () => {
    expect(resolveReplyLanguage({ latest: 'tere', earlier: english }).language).toBe('et');
    expect(resolveReplyLanguage({ latest: 'Good morning!', earlier: estonian }).language).toBe('en');
  });

  it('nothing recognisable: the fallback', () => {
    expect(resolveReplyLanguage({ latest: '42', fallback: 'et' })).toMatchObject({ language: 'et', reason: 'default' });
    expect(resolveReplyLanguage({ latest: '???' })).toMatchObject({ language: 'en', reason: 'default' });
  });
});

describe('explicit requests and translation', () => {
  it.each([
    ['Please answer in English.', 'en'],
    ['reply to me in Estonian from now on', 'et'],
    ['switch to English', 'en'],
    ['In Estonian please', 'et'],
    ['Vasta inglise keeles.', 'en'],
    ['palun eesti keeles', 'et'],
    ['räägime eesti keeles edasi', 'et'],
    ['kirjuta see inglise keeles', 'en'],
  ] as const)('"%s" → reply in %s, now and for the rest of the conversation', (text, language) => {
    expect(languageRequest(text)).toEqual({ language, kind: 'reply' });
    expect(resolveReplyLanguage({ latest: text, preference: language === 'et' ? 'en' : 'et' })).toMatchObject({ language, reason: 'explicit' });
    const later = language === 'et' ? 'Can you explain how this works in more detail?' : 'Kas sa saad seda täpsemalt selgitada?';
    expect(resolveReplyLanguage({ latest: later, earlier: [text] })).toMatchObject({ language, reason: 'earlier_request' });
  });

  it('a later request overrides an earlier one', () => {
    expect(resolveReplyLanguage({ latest: 'ok', earlier: ['answer in English', 'nüüd vasta eesti keeles'] }).language).toBe('et');
  });

  it.each([
    ['Translate "tere hommikust" into English', 'en', 'en'],
    ['Tõlgi see lause inglise keelde: ma lähen homme poodi.', 'et', 'en'],
    ['Kuidas on "thank you" eesti keeles?', 'et', 'et'],
    ['How do you say "good luck" in Estonian?', 'en', 'et'],
  ] as const)('"%s": reply in %s, translation into %s', (text, language, translateTo) => {
    const resolved = resolveReplyLanguage({ latest: text });
    expect(resolved).toMatchObject({ language, translateTo });
    expect(replyLanguageInstruction(resolved)).toMatch(/translation/);
  });

  it('naming a language is not a request', () => {
    expect(languageRequest('Estonian has fourteen grammatical cases.')).toBeNull();
    expect(languageRequest('Eesti keel on ilus.')).toBeNull();
    expect(languageRequest('I wrote the docs in English last year.')).toBeNull();
  });
});

describe('preference', () => {
  it('a fixed preference decides unless the user asks otherwise', () => {
    expect(resolveReplyLanguage({ latest: 'What is the capital of Finland?', preference: 'et' })).toMatchObject({ language: 'et', reason: 'preference' });
    expect(resolveReplyLanguage({ latest: 'Mis on Soome pealinn?', preference: 'en' })).toMatchObject({ language: 'en', reason: 'preference' });
    expect(resolveReplyLanguage({ latest: 'answer in English', preference: 'et' })).toMatchObject({ language: 'en', reason: 'explicit' });
  });

  it('automatic follows the user', () => {
    expect(resolveReplyLanguage({ latest: 'Mis on Soome pealinn?', preference: 'auto', fallback: 'en' }).language).toBe('et');
  });
});

describe('reply check', () => {
  it('the Dutch reply to "tere" is a mismatch for Estonian', () => {
    expect(
      checkReplyLanguage('Hallo! Het lijkt erop dat je een typfout hebt gemaakt. Bedoelde je misschien iets anders? Laat het me weten, dan help ik je graag verder.', 'et'),
    ).toBe('mismatch');
  });

  it('an English reply is a mismatch for Estonian, an Estonian one for English', () => {
    const english = 'Hello! How can I help you today? Let me know what you would like to talk about and I will do my best.';
    const estonian = 'Tere! Kuidas ma saan sind täna aidata? Anna teada, millest sa rääkida tahad, ja ma püüan aidata nii hästi kui oskan.';
    expect(checkReplyLanguage(english, 'et')).toBe('mismatch');
    expect(checkReplyLanguage(estonian, 'en')).toBe('mismatch');
    expect(checkReplyLanguage(estonian, 'et')).toBe('match');
    expect(checkReplyLanguage(english, 'en')).toBe('match');
  });

  it('short replies, code, quotations and technical terms are not judged as wrong', () => {
    expect(checkReplyLanguage('Tere! 👋', 'et')).toBe('unsure');
    expect(checkReplyLanguage('Hello!', 'et')).toBe('unsure');
    expect(
      checkReplyLanguage('Käivita see käsk:\n```bash\npnpm --filter @cortexchat/web dev\nnpm install --save-dev typescript eslint prettier vitest\n```\nSee teeb kõik vajaliku.', 'et'),
    ).not.toBe('mismatch');
    expect(
      checkReplyLanguage('Ingliskeelne tsitaat:\n> The quick brown fox jumps over the lazy dog and keeps running all the way home.\nSee on näide.', 'et'),
    ).not.toBe('mismatch');
    expect(
      checkReplyLanguage('Kasuta Docker Compose faili, Nginx reverse proxy konfiguratsiooni ja Let’s Encrypt sertifikaati, siis töötab HTTPS korralikult.', 'et'),
    ).toBe('match');
  });
});
