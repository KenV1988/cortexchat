import { describe, expect, it } from 'vitest';
import { decideExactAnswer, detectExactRequest, renderExactAnswer, type ExactCandidate } from '../exactRecall.js';
import { extractExactValues } from '../memoryText.js';

const DAY = Date.UTC(2026, 11, 5);
let n = 0;
const mem = (content: string, extra: Partial<ExactCandidate> = {}): ExactCandidate => ({
  id: `m${++n}`,
  content,
  kind: 'fact',
  createdAt: DAY,
  confirmation: 'confirmed',
  provenance: 'user_explicit',
  status: 'current',
  ...extra,
});

function answer(question: string, memories: ExactCandidate[], options: { projectId?: string; namedProjectIds?: string[] } = {}) {
  const request = detectExactRequest(question);
  if (!request) return { request, decision: undefined, text: undefined };
  const decision = decideExactAnswer(request, memories, options);
  return { request, decision, text: decision.kind === 'none' ? undefined : renderExactAnswer(decision, request.language) };
}

describe('exact values in stored text', () => {
  it('finds each kind of value exactly as written, case and punctuation kept', () => {
    const values = extractExactValues(
      'Commit a1b2c3d4e5f6 is live at https://Staging.Example.ee/api?v=2, files in C:\\Apps\\CortexChat\\run.bat, version v0.6.1, run `pnpm --filter @cortexchat/web dev`, since 2026-12-05 kell 18:30, ticket CC-4471, ref 4471 2200.',
    );
    const of = (type: string) => values.filter((v) => v.type === type).map((v) => v.value);
    expect(of('hash')).toEqual(['a1b2c3d4e5f6']);
    expect(of('url')).toEqual(['https://Staging.Example.ee/api?v=2']);
    expect(of('path')).toEqual(['C:\\Apps\\CortexChat\\run.bat']);
    expect(of('version')).toEqual(['v0.6.1']);
    expect(of('code')).toEqual(['pnpm --filter @cortexchat/web dev']);
    expect(of('date')).toEqual(['2026-12-05']);
    expect(of('time')).toEqual(['kell 18:30']);
    expect(of('identifier')).toEqual(['CC-4471']);
    expect(of('number')).toEqual(['4471 2200']);
    // A value is reported once, as its longest kind: no "Example.ee" domain inside the URL, no "run.bat" domain inside the path.
    expect(of('domain')).toEqual([]);
  });

  it('keeps the Estonian codes the local model changed when retelling them', () => {
    expect(extractExactValues('Projekti Muide kood on reede79527.').map((v) => v.value)).toEqual(['reede79527']);
    expect(extractExactValues('Release branch is build-07.').map((v) => v.value)).toEqual(['build-07']);
    expect(extractExactValues('Täna õhtul joon kakao71687 Muides.').map((v) => v.value)).toEqual(['kakao71687']);
  });
});

describe('which messages are requests for one stored value', () => {
  it.each([
    ['What is the upgrade test reference?', 'en', ['reference']],
    ['Mis on projekti Muide kood?', 'et', ['reference']],
    ['Mis on staging serveri aadress?', 'et', ['address']],
    ['Which commit fixed the login bug?', 'en', ['hash']],
    ['Millal tehakse varundus?', 'et', ['date']],
    ['What port does the dev server use?', 'en', ['setting']],
    ['Mis käsuga rakendus käivitatakse?', 'et', ['command']],
    ['What did we decide about the backups?', 'en', ['decision']],
    ['Mida me otsustasime varunduse kohta?', 'et', ['decision']],
  ])('%s', (question, language, concepts) => {
    const request = detectExactRequest(question);
    expect(request).toBeDefined();
    expect(request!.language).toBe(language);
    for (const c of concepts) expect(request!.concepts).toContain(c);
  });

  it.each([
    'Tere! Kuidas läheb?',
    'What is the capital of Finland?',
    'Explain why the backup runs on Fridays.',
    'Selgita, miks varundus käib reedeti.',
    'Kuidas ma staging serveri aadressi muudan?',
    'Write a commit message for the login fix.',
    'Compare version 0.6.0 and version 0.6.1.',
    'What is the URL? And which branch is it on?',
  ])('not a plain value request: %s', (question) => {
    expect(detectExactRequest(question)).toBeUndefined();
  });
});

describe('answering from stored memory', () => {
  it('answers with the stored text and the value exactly, with its source (EN)', () => {
    const { decision, text } = answer('What is the upgrade test reference?', [mem('The upgrade test reference is UPG-4471-kask.'), mem('The capital of Estonia is Tallinn.')]);
    expect(decision).toMatchObject({ kind: 'answer', values: [{ value: 'UPG-4471-kask' }] });
    expect(text).toContain('> The upgrade test reference is UPG-4471-kask.');
    expect(text).toContain('Value: `UPG-4471-kask`');
    expect(text).toContain('Source: saved memory, 2026-12-05 (confirmed by you).');
  });

  it('answers the Estonian identifier questions character for character (ET)', () => {
    const memories = [
      mem('Projekti Muide kood on reede79527.', { confirmation: 'unconfirmed', provenance: 'user_stated' }),
      mem('Projekti Kask kood on lauantai-31.'),
      mem('Release branch is build-07.'),
    ];
    const muide = answer('Mis on projekti Muide kood?', memories);
    expect(muide.decision).toMatchObject({ kind: 'answer', values: [{ value: 'reede79527' }] });
    expect(muide.text).toContain('Väärtus: `reede79527`');
    expect(muide.text).toContain('sinu öeldud, kinnitamata');
    expect(answer('Mis on release branchi tunnus?', memories).decision).toMatchObject({ kind: 'answer', values: [{ value: 'build-07' }] });
  });

  it('reaches an English memory from an Estonian question through the shared concept and a shared word', () => {
    const { decision, text } = answer('Mis on uuenduse testi viide?', [mem('The upgrade test reference is UPG-4471-kask.')]);
    expect(decision).toMatchObject({ kind: 'answer' });
    expect(text).toContain('Salvestatud mälus on:');
    expect(text).toContain('> The upgrade test reference is UPG-4471-kask.');
  });

  it('keeps URLs, hashes, paths, commands and versions exactly', () => {
    const memories = [
      mem('Our staging site is https://Staging.Example.ee/App?x=1.'),
      mem('The login bug was fixed in commit 9f3c2a7e1b.'),
      mem('The start script is C:\\Apps\\CortexChat\\run.bat.'),
      mem('Start the dev server with `pnpm --filter @cortexchat/web dev`.'),
      mem('The production release version is v2.10.3-rc.1.'),
    ];
    expect(answer('What is our staging site address?', memories).decision).toMatchObject({ values: [{ value: 'https://Staging.Example.ee/App?x=1' }] });
    expect(answer('Which commit fixed the login bug?', memories).decision).toMatchObject({ values: [{ value: '9f3c2a7e1b' }] });
    expect(answer('What is the start script path?', memories).decision).toMatchObject({ values: [{ value: 'C:\\Apps\\CortexChat\\run.bat' }] });
    expect(answer('What command starts the dev server?', memories).decision).toMatchObject({ values: [{ value: 'pnpm --filter @cortexchat/web dev' }] });
    expect(answer('What is the production release version?', memories).decision).toMatchObject({ values: [{ value: 'v2.10.3-rc.1' }] });
  });

  it('answers a decision with the stored decision itself (ET and EN)', () => {
    const decision = mem('Otsus: varundus tehakse reedeti kell 18.', { kind: 'decision', projectId: 'p1', projectName: 'Kodu' });
    const et = answer('Millal tehakse varundus?', [decision], { projectId: 'p1' });
    expect(et.decision).toMatchObject({ kind: 'answer', values: [{ value: 'kell 18' }] });
    expect(et.text).toContain('projekt „Kodu”');
    const en = answer('What did we decide about the deploy window?', [mem('We decided the deploy window is Tuesday 09:00-11:00.', { kind: 'decision' })]);
    expect(en.decision).toMatchObject({ kind: 'answer' });
    expect(en.text).toContain('> We decided the deploy window is Tuesday 09:00-11:00.');
  });

  it('shows conflicting stored values and chooses none', () => {
    const a = mem('The staging address is https://staging.example.ee.');
    const b = mem('The staging address is https://stage.example.ee.');
    const { decision, text } = answer('What is the staging address?', [a, b]);
    expect(decision?.kind).toBe('conflict');
    expect(text).toContain('https://staging.example.ee');
    expect(text).toContain('https://stage.example.ee');
    expect(text).toMatch(/not choosing between them/);
    // A recorded contradiction is shown too, even when one memory matches the question better.
    const c = mem('The staging address is https://staging.example.ee.', { conflictWith: 'x2' });
    const d = mem('Staging moved to https://new.example.ee.', { id: 'x2' });
    expect(answer('What is the staging address?', [c, d]).decision?.kind).toBe('conflict');
  });

  it('does not answer when no stored memory clearly holds the value, and never invents one', () => {
    expect(answer('What is the production database port?', [mem('The staging address is https://staging.example.ee.')]).decision).toMatchObject({ kind: 'none' });
    // A memory about something else that happens to hold a value of the same kind.
    expect(answer('Mis on raamatupidamise viitenumber?', [mem('Projekti Muide kood on reede79527.')]).decision).toMatchObject({ kind: 'none' });
    expect(answer('What is the staging address?', []).decision).toMatchObject({ kind: 'none' });
  });

  it('uses only memories that hold now: never history, one awaiting approval, or a credential', () => {
    expect(answer('What is the staging address?', [mem('The staging address is https://old.example.ee.', { status: 'superseded' })]).decision?.kind).toBe('none');
    expect(answer('What is the staging address?', [mem('The staging address is https://new.example.ee.', { confirmation: 'pending' })]).decision?.kind).toBe('none');
    expect(answer('What is the deploy key?', [mem('The deploy key is sk-live-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a.')]).decision?.kind).toBe('none');
  });

  it('in a project conversation, the only project memory with the asked kind of value answers a question in the other language', () => {
    const own = mem('The project reference is UPG-4471-kask.', { projectId: 'p1', projectName: 'Upgrade' });
    const other = mem('The project reference is ZZ-1000.', { projectId: 'p2', projectName: 'Other' });
    // No word of "Mis on viide?" is in the English memory; the project and the concept decide, the value is never translated.
    expect(answer('Mis on viide?', [own, other], { projectId: 'p1' }).decision).toMatchObject({ kind: 'answer', memory: { id: own.id } });
    // Outside a project the same question is ambiguous: nothing is chosen.
    expect(answer('Mis on viide?', [own, other]).decision?.kind).toBe('none');
  });

  it('a question that names another project is not answered from this project memory', () => {
    const shop = mem('The deploy command is `pnpm deploy:shop`.', { projectId: 'shop', projectName: 'Kenshop' });
    // Shared concept ("command") and one shared word ("deploy") are not enough when the question is about Northstar CRM.
    expect(answer('What is the deploy command for Northstar CRM?', [shop], { projectId: 'shop' }).decision?.kind).toBe('none');
    expect(answer('What is the deploy command for Northstar CRM?', [shop], { projectId: 'shop', namedProjectIds: ['crm'] }).decision?.kind).toBe('none');
    const crm = mem('The deploy command is `make release-crm`.', { projectId: 'crm', projectName: 'Northstar CRM' });
    expect(answer('What is the deploy command for Northstar CRM?', [shop, crm], { projectId: 'shop', namedProjectIds: ['crm'] }).decision).toMatchObject({ kind: 'answer', memory: { id: crm.id } });
  });

  it('never breaks a value that contains backticks out of its code span', () => {
    const text = renderExactAnswer({ kind: 'answer', memory: mem('x'), values: [{ type: 'code', value: 'echo `date`' }] }, 'en');
    expect(text).toContain('Value: `` echo `date` ``');
  });
});
