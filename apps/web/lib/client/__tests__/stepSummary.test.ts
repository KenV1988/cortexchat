import { describe, expect, it } from 'vitest';
import { createTranslator } from '../../i18n';
import { stepSummary } from '../stepSummary';

const et = createTranslator('et');
const en = createTranslator('en');

describe('agent timeline lines written by the application', () => {
  it('are shown in Estonian in the Estonian interface', () => {
    expect(stepSummary(et, 'Task created')).toBe('Ülesanne loodud');
    expect(stepSummary(et, 'RUNNING → COMPLETED')).toBe(`${et('agents.state.RUNNING')} → ${et('agents.state.COMPLETED')}`);
    expect(stepSummary(et, 'RUNNING → COMPLETED')).not.toContain('RUNNING');
    expect(stepSummary(et, 'Plan with 3 steps')).toBe('Plaan, 3 sammu');
    expect(stepSummary(et, 'Needs approval: write_file notes.md')).toBe('Vajab kinnitust: write_file notes.md');
    expect(stepSummary(et, 'Task created')).not.toMatch(/Task|created/);
  });

  it('keep a stored note and unknown text unchanged instead of guessing', () => {
    expect(stepSummary(et, 'PAUSED → RUNNING: resumed by the user')).toBe(`${et('agents.state.PAUSED')} → ${et('agents.state.RUNNING')}: resumed by the user`);
    expect(stepSummary(et, 'Something the model wrote')).toBe('Something the model wrote');
    expect(stepSummary(et, 'FOO → BAR')).toBe('FOO → BAR');
  });

  it('read the same as before in English', () => {
    for (const s of ['Task created', 'Continuing without a plan', 'Plan with 3 steps', 'Needs approval: x', 'Search: vat rate']) expect(stepSummary(en, s)).toBe(s);
    expect(stepSummary(en, 'Plan with 1 steps')).toBe('Plan with 1 step');
  });
});
