import { describe, expect, it } from 'vitest';
import { assessRequest } from '../requestIntent.js';

describe('assessRequest', () => {
  it.each([
    ['Hello!', 'conversation'],
    ['Tere hommikust', 'conversation'],
    ['What is the capital of Estonia?', 'factual'],
    ['Mis on Eesti pealinn?', 'factual'],
    ['Why is SQLite a good fit for a local app? Compare it with PostgreSQL.', 'reasoning'],
    ['Selgita, miks SQLite sobib kohalikule rakendusele', 'reasoning'],
    ['What is 17 * 23?', 'math'],
    ['Arvuta 15 protsenti 240 eurost', 'math'],
    ['Write a Python function that reverses a string', 'coding'],
    ['Kirjuta funktsioon, mis pöörab stringi ümber', 'coding'],
    ['Show me what is in src/index.ts', 'file_inspection'],
    ['Näita, mis on failis src/index.ts', 'file_inspection'],
    ['Fix the bug in src/price.js', 'file_modification'],
    ['Paranda viga failis src/price.js', 'file_modification'],
    ['What changed in the last commit of this repo?', 'repository'],
    ['Mis muutus selle repositooriumi viimases commitis?', 'repository'],
    ['Continue where we left off last time', 'project_continuation'],
    ['Jätka sealt, kus eelmisel korral pooleli jäi', 'project_continuation'],
    ['Research how other tools handle junctions', 'research'],
    ['Uuri, kuidas teised tööriistad seda lahendavad', 'research'],
    ['Remember that I prefer short answers', 'memory'],
    ['Jäta meelde, et eelistan lühikesi vastuseid', 'memory'],
    ['Deploy this to the server', 'external_action'],
    ['Avalda see versioon', 'external_action'],
    // Mixed Estonian and English in one message.
    ['Paranda bug failis src/price.js ja run the tests', 'file_modification'],
  ])('%s → %s', (text, intent) => {
    expect(assessRequest(text).intent).toBe(intent);
  });

  it('never sends a simple request to an agent', () => {
    for (const text of ['Hello!', 'Tere!', 'What is 2 + 2?', 'Mis kell on?', 'Thanks, that helps', 'Explain recursion briefly', 'Write a haiku about autumn']) {
      const a = assessRequest(text);
      expect(a.agent, text).toBe(false);
      expect(a.needs.planning, text).toBe(false);
    }
  });

  it('asks for planning, verification and permission for a multi-step change', () => {
    const a = assessRequest('Find the failing test in the repo, fix the bug in src/price.js, then run the tests and commit the change.');
    expect(a.agent).toBe(true);
    expect(a.complexity).toBe('complex');
    expect(a.needs).toMatchObject({ tools: true, planning: true, verification: true, permission: true, multipleSteps: true });
  });

  it('does the same in Estonian', () => {
    const a = assessRequest('Leia repost katkine test, paranda viga failis src/price.js, seejärel käivita testid ja tee commit.');
    expect(a.agent).toBe(true);
    expect(a.complexity).toBe('complex');
    expect(a.needs.planning).toBe(true);
  });

  it('treats a "how do I" question about files as a question, not as a change', () => {
    expect(assessRequest('How do I rename a file in git?').intent).not.toBe('file_modification');
  });

  it('is deterministic and reports the rules that fired', () => {
    const a = assessRequest('Fix the bug in src/price.js');
    expect(assessRequest('Fix the bug in src/price.js')).toEqual(a);
    expect(a.signals.length).toBeGreaterThan(0);
  });
});
