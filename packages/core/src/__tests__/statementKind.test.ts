import { describe, expect, it } from 'vitest';
import { isUnqualifiedAgreement, sentenceAround, statementKind } from '../statementKind.js';

describe('statementKind', () => {
  it.each([
    ['I prefer short answers.', 'plain'],
    ['Eelistan lühikesi vastuseid.', 'plain'],
    ['We use PostgreSQL for the shop.', 'plain'],
    ['Always answer in Estonian.', 'standing'],
    ['From now on, use metric units.', 'standing'],
    ['Vasta alati eesti keeles.', 'standing'],
    ['Edaspidi kasuta meetermõõdustikku.', 'standing'],
    ['Ära kunagi kasuta emotikone, mitte kunagi.', 'standing'],
    ['For now, answer in English.', 'temporary'],
    ['Today I am working from the Tartu office.', 'temporary'],
    ['In this conversation call me Captain.', 'temporary'],
    ['Praegu vasta inglise keeles.', 'temporary'],
    ['Seekord tee lühidalt.', 'temporary'],
    ['Täna töötan Tartu kontoris.', 'temporary'],
    ['If I were using Windows, I would install it with winget.', 'hypothetical'],
    ['Suppose that I lived in Berlin.', 'hypothetical'],
    ["Let's say my budget is 500 euros.", 'hypothetical'],
    ['Oletame, et ma elan Berliinis.', 'hypothetical'],
    ['Kui ma oleksin Windowsi kasutaja, paigaldaksin selle wingetiga.', 'hypothetical'],
    ['Kujuta ette, et mu eelarve on 500 eurot.', 'hypothetical'],
    ['For example, I could say that I like cats.', 'example'],
    ['Näiteks võiksin öelda, et mulle meeldivad kassid.', 'example'],
    ['My boss said we use Jira for everything.', 'quotation'],
    ['According to the docs the port is 8080.', 'quotation'],
    ['Ülemus ütles, et me kasutame Jirat.', 'quotation'],
    ['Lugesin, et parim andmebaas on MongoDB.', 'quotation'],
    ['I am the king of Estonia, just kidding.', 'joke'],
    ['I live on the moon lol', 'joke'],
    ['Ma elan Kuul, tegin nalja.', 'joke'],
    ['Olen Eesti kuningas 😂', 'joke'],
  ])('%s → %s', (text, kind) => {
    expect(statementKind(text)).toBe(kind);
  });

  it('judges the sentence the memory rests on, not the whole message', () => {
    const message = 'I work at Acme. If I were rich, I would live in Monaco. For now I am tired.';
    expect(statementKind(message, 'I work at Acme')).toBe('plain');
    expect(statementKind(message, 'I would live in Monaco')).toBe('hypothetical');
    expect(sentenceAround(message, 'I work at Acme')).toBe('I work at Acme.');
  });

  it('recognises words the user put in quotation marks as somebody else’s', () => {
    expect(statementKind('The error says "I prefer tabs over spaces" somewhere.', 'I prefer tabs over spaces')).toBe('quotation');
    expect(statementKind('Veateade on „eelistan tabulaatoreid“.', 'eelistan tabulaatoreid')).toBe('quotation');
    expect(statementKind('I said "hello" and I prefer tabs.', 'I prefer tabs')).toBe('plain');
  });
});

describe('isUnqualifiedAgreement', () => {
  it.each(['Yes', 'yes please', 'Jah', 'Jah, tee nii', 'Sounds good', 'Sobib', 'ok', 'Exactly.'])('accepts %s', (reply) => {
    expect(isUnqualifiedAgreement(reply)).toBe(true);
  });
  it.each(['Yes, but not for the shop project', 'ok whatever', 'Sure — actually no', 'Jah, aga mitte alati', 'vist jah', 'Yes? What do you mean', 'No', 'Ei', 'maybe', 'Tegelikult mitte', ''])('refuses %s', (reply) => {
    expect(isUnqualifiedAgreement(reply)).toBe(false);
  });
});

describe('uw', () => {
  it('treats Estonian letters as part of a word', async () => {
    const { uw } = await import('../unicodeWord.js');
    expect(/\bära\b/.test('ära tee')).toBe(false); // the ASCII boundary misses it
    expect(uw(/\bära\b/).test('ära tee')).toBe(true);
    expect(uw(/\bõpi\w*/).exec('ma õpin täna')?.[0]).toBe('õpin');
    expect(uw(/\büks\b/).test('kaksüks')).toBe(false);
    expect(uw(/[\w.-]+\.ts\b/).exec('ava fail tööriist.ts kohe')?.[0]).toBe('tööriist.ts');
  });
});

describe('defects found by the Phase 4 memory benchmark', () => {
  it('reads the conditional mood as hypothetical, in English and Estonian', () => {
    expect(statementKind('If I moved to Tartu, I would need a new office.')).toBe('hypothetical');
    expect(statementKind('Kui ma koliksin Tartusse, oleks mul vaja uut kontorit.')).toBe('hypothetical');
    expect(statementKind('We could switch to Shopify if the fees dropped.')).toBe('hypothetical');
    // "kui" as "when", in the indicative, is an ordinary statement.
    expect(statementKind('Kui arve on makstud, saadame kauba teele.')).toBe('plain');
    expect(statementKind('If the build fails, the deploy stops.')).toBe('plain');
  });

  it('treats an Estonian "never do" as a standing instruction', () => {
    expect(statementKind('Ära kunagi kasuta minu koodis lühendeid.')).toBe('standing');
    expect(statementKind('Ärge enam saatke mulle PDF-e.')).toBe('standing');
  });

  it('needs agreement to be said: a reply that only lacks a "no" confirms nothing', () => {
    expect(isUnqualifiedAgreement('Thanks. Now show me the code.')).toBe(false);
    expect(isUnqualifiedAgreement('Aitäh, edasi.')).toBe(false);
    expect(isUnqualifiedAgreement('Interesting.')).toBe(false);
    expect(isUnqualifiedAgreement('Correct.')).toBe(true);
    expect(isUnqualifiedAgreement('Õige.')).toBe(true);
    expect(isUnqualifiedAgreement('Jah, teeme nii')).toBe(true);
    expect(isUnqualifiedAgreement('Yes, but not for the mobile site.')).toBe(false);
  });
});
