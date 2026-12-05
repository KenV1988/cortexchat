import { describe, expect, it } from 'vitest';
import {
  commandLine,
  entryFor,
  parseCommandResult,
  parseReport,
  searchResultCount,
  splitArguments,
  splitMarkers,
  STEP_MARK,
} from '../agentView';

describe('agent view helpers', () => {
  it('a failed program never shows the success mark', () => {
    expect(STEP_MARK.failed).toBe('✗');
    expect(STEP_MARK.error).toBe('✗');
    expect(STEP_MARK.failed).not.toBe(STEP_MARK.ok);
  });

  it('reads the recorded run_command result and nothing else', () => {
    const r = parseCommandResult(
      '{"exitCode":1,"stdout":"","stderr":"FAIL\\n","timedOut":false,"truncated":false,"durationMs":38,"backend":"local_process","networkIsolated":false}',
    );
    expect(r).toMatchObject({
      exitCode: 1,
      stderr: 'FAIL\n',
      backend: 'local_process',
      networkIsolated: false,
    });
    expect(parseCommandResult('{"path":"src/a.js"}')).toBeUndefined();
    expect(parseCommandResult('exit code 1')).toBeUndefined();
    expect(parseCommandResult(undefined)).toBeUndefined();
  });

  it('connects report markers to pages through the list the app appended, not by page number', () => {
    const text =
      'Text [S1] and [S2].\n\nSources\n[S1] Tips — http://h/blog/injected, published 2026-01-20, retrieved 2026-12-05\n[S2] Guide — http://h/gov/guide, published 2025-11-02, retrieved 2026-12-05 (supplied, not cited)\n[S3] My notes.pdf';
    const report = parseReport(text);
    expect(report.body).toBe('Text [S1] and [S2].');
    expect(report.entries).toEqual([
      { n: 1, url: 'http://h/blog/injected', cited: true },
      { n: 2, url: 'http://h/gov/guide', cited: false },
      { n: 3, cited: true },
    ]);
    // The retrieved-pages list numbers pages differently: page 1 here is report marker S2.
    expect(
      entryFor({ url: 'http://h/gov/guide', finalUrl: 'http://h/gov/guide' }, report.entries)?.n,
    ).toBe(2);
    expect(
      entryFor({ url: 'http://h/other', finalUrl: 'http://h/other' }, report.entries),
    ).toBeUndefined();
    expect(splitMarkers(report.body)).toEqual([
      { text: 'Text ' },
      { marker: 1 },
      { text: ' and ' },
      { marker: 2 },
      { text: '.' },
    ]);
  });

  it('a report without an appended list is shown whole', () => {
    expect(parseReport('No sources here [S1].')).toEqual({
      body: 'No sources here [S1].',
      entries: [],
    });
  });

  it('counts search results from the recorded step result', () => {
    expect(searchResultCount('A — http://a\nB — https://b')).toBe(2);
    expect(searchResultCount('no results')).toBe(0);
    expect(searchResultCount(undefined)).toBeUndefined();
  });

  it('splits and shows arguments without a shell', () => {
    expect(splitArguments('"C:\\tools\\my server.js" --port 3')).toEqual([
      'C:\\tools\\my server.js',
      '--port',
      '3',
    ]);
    expect(commandLine(['node', 'my file.js', ''])).toBe('node "my file.js" ""');
  });
});
