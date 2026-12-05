import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REHYPE_PLUGINS, REMARK_PLUGINS } from '../markdownPlugins';
import { prepareMath } from '../mathText';

/** The reply text rendered exactly as the chat view renders it (minus the React components for code and links). */
const render = (text: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: REMARK_PLUGINS, rehypePlugins: REHYPE_PLUGINS }, prepareMath(text)));
/** The markup without KaTeX's <annotation>, which carries the TeX source as plain text for assistive technology. */
const visible = (html: string) => html.replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, '');
const mathCount = (html: string) => (html.match(/class="katex"/g) ?? []).length;
const displayCount = (html: string) => (html.match(/class="katex-display"/g) ?? []).length;

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  // strict: 'warn' reports some input on the console; that is expected here.
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

describe('prepareMath', () => {
  it('leaves text without math alone', () => {
    expect(prepareMath('Hello **world**')).toBe('Hello **world**');
  });

  it('escapes currency so it stays prose (EN and ET)', () => {
    expect(prepareMath('It costs $5 and $10.')).toBe('It costs \\$5 and \\$10.');
    expect(prepareMath('Hind on $5–$10 ja kokku $15')).toBe('Hind on \\$5–\\$10 ja kokku \\$15');
    expect(prepareMath('between $5,$10 or US$5 and US$6')).not.toMatch(/(?<!\\)\$/);
    expect(prepareMath('$HOME and $PATH')).toBe('\\$HOME and \\$PATH');
  });

  it('keeps real inline math and converts \\( \\) and \\[ \\]', () => {
    expect(prepareMath('so $x^2$ grows')).toBe('so $x^2$ grows');
    expect(prepareMath('Euler: \\(e^{i\\pi}+1=0\\).')).toBe('Euler: $e^{i\\pi}+1=0$.');
    expect(prepareMath('Then\n\\[\na^2+b^2=c^2\n\\]\nend')).toBe('Then\n$$\na^2+b^2=c^2\n$$\nend');
    expect(prepareMath('$$x = 1$$')).toBe('$$\nx = 1\n$$');
    expect(prepareMath('inline $$x$$ here')).toBe('inline $$x$$ here');
  });

  it('never touches code', () => {
    const code = '```sh\necho $HOME $5\n```\nand `cost $5 and $10` here';
    expect(prepareMath(code)).toBe('```sh\necho $HOME $5\n```\nand `cost $5 and $10` here');
    expect(prepareMath('~~~\n\\(x\\)\n~~~')).toBe('~~~\n\\(x\\)\n~~~');
  });

  it('a dollar sign in an unfinished stream stays text until its partner arrives', () => {
    expect(prepareMath('The value $x^2')).toBe('The value \\$x^2');
    expect(prepareMath('The value $x^2$')).toBe('The value $x^2$');
  });
});

describe('math in replies', () => {
  it('renders common formulas inline and as blocks', () => {
    const html = render('Roots: $x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}$\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$\n\nAnd \\(\\alpha + \\beta\\) plus\n\n\\[\n\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}\n\\]');
    expect(mathCount(html)).toBe(4);
    expect(displayCount(html)).toBe(2);
    expect(html).toContain('<math'); // MathML for screen readers
    expect(visible(html)).not.toContain('\\frac');
  });

  it('currency is not typeset', () => {
    const html = render('A coffee costs $5 and a cake $10, so $15 in total.');
    expect(mathCount(html)).toBe(0);
    expect(html).toContain('A coffee costs $5 and a cake $10, so $15 in total.');
    expect(mathCount(render('Kohv maksab $5 ja kook $10.'))).toBe(0);
  });

  it('invalid input is shown as its source text, not thrown', () => {
    const html = render('Broken: $\\frac{1}{$ and $\\badcommand{x}$ end');
    expect(html).toContain('katex-error');
    expect(html).toContain('\\badcommand{x}');
    expect(html).toContain('end');
  });

  it('refuses links, HTML and other trusted commands', () => {
    const attempts = [
      '$\\href{javascript:alert(1)}{click}$',
      '$\\url{https://example.com/x}$',
      '$\\htmlClass{evil}{x}$',
      '$\\htmlId{evil}{x}$',
      '$\\htmlStyle{background:url(https://example.com/t)}{x}$',
      '$\\htmlData{foo=bar}{x}$',
      '$\\includegraphics{https://example.com/a.png}$',
      '$$\n\\href{https://example.com}{x}\n$$',
    ];
    for (const text of attempts) {
      const html = visible(render(text));
      expect(html, text).not.toMatch(/<a\s/);
      expect(html, text).not.toContain('href=');
      expect(html, text).not.toContain('<img');
      expect(html, text).not.toContain('class="evil"');
      expect(html, text).not.toContain('id="evil"');
      expect(html, text).not.toContain('data-foo');
      expect(html, text).not.toContain('url(https');
    }
  });

  it('raw HTML in the text is never rendered as HTML, inside or outside math', () => {
    const html = render('<img src=x onerror=alert(1)> and $<script>alert(1)</script>$ and $\\text{<b>x</b>}$');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<b>');
  });

  it('sizes and macro expansion are bounded', () => {
    const huge = visible(render('$\\rule{100000em}{100000em}$'));
    expect(huge).not.toMatch(/100000em/);
    expect(huge).toContain('border-right-width:20em');
    const bomb = render(`$${'\\def\\a{\\b\\b}\\def\\b{\\c\\c}\\def\\c{\\d\\d}\\def\\d{\\e\\e}\\def\\e{\\f\\f}\\def\\f{xx}'}\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a$`);
    expect(bomb).toContain('katex-error');
  });

  it('citation markers inside math stay math; outside they become chips', () => {
    const html = render('See [S1] and $[S2]$');
    expect(html).toContain('<cite data-n="1">S1</cite>');
    expect(html).not.toContain('data-n="2"');
  });

  it('code keeps its dollar signs and is not typeset', () => {
    const html = render('```js\nconst price = `$${a}` + "$5 and $10";\n```');
    expect(mathCount(html)).toBe(0);
    expect(html).toContain('$5 and $10');
  });
});
