import { describe, it, expect } from 'vitest';
import { PROPERTY_NAME, checkActionBlock, normalizeContentBody, splitBraceBlock } from '../validators/action-block';
import { lintRawLine } from '../validators/lint-line';

const ABP_PROPERTY_NAME = /^(-?[a-z]+)+$/;
const ABP_BRACE_NORMALIZE = /^(.*) +\{( *.* *: *[^;]+ *(;)? *)\} *$/;

function sameAsAbp(body: string): boolean {
  const abp = ABP_BRACE_NORMALIZE.exec(body);
  const ours = splitBraceBlock(body);
  if (!abp || !ours) return !abp && !ours;
  return abp[1].trim() === ours.selector.trim() && abp[2] === ours.inner;
}

describe('splitBraceBlock', () => {
  it('matches ABP on every string up to 7 characters of " {}:;a"', () => {
    const alphabet = [' ', '{', '}', ':', ';', 'a'];
    let layer = [''];
    const mismatches: string[] = [];
    for (let length = 1; length <= 7; length++) {
      layer = layer.flatMap(prefix => alphabet.map(ch => prefix + ch));
      for (const body of layer) if (!sameAsAbp(body)) mismatches.push(body);
    }
    expect(mismatches).toEqual([]);
  });

  it('matches ABP on longer random bodies', () => {
    const alphabet = ' {}:;ab ';
    let seed = 42;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const mismatches: string[] = [];
    for (let n = 0; n < 5000; n++) {
      const length = 8 + Math.floor(next() * 17);
      const body = Array.from({ length }, () => alphabet[Math.floor(next() * alphabet.length)]).join('');
      if (!sameAsAbp(body)) mismatches.push(body);
    }
    expect(mismatches).toEqual([]);
  });

  it.each([
    ['spaces after the colon', 'a {:' + ' '.repeat(5000) + 'x;y}'],
    ['many brace candidates', 'a {'.repeat(2000) + '}'],
    ['many colons', 'a {' + ': '.repeat(2500) + ';x}'],
  ])('handles %s quickly', (_label, body) => {
    const start = performance.now();
    normalizeContentBody(body);
    expect(performance.now() - start).toBeLessThan(250);
  });
});

describe('action block property names', () => {
  it.each([
    'color', 'display', '-webkit-box', 'background-color', 'a-b-c', 'x',
    '', '-', '--custom', 'a--b', 'a-', 'A', 'margin top', 'z-index1', '-moz-',
  ])('matches ABP for %j', name => {
    expect(PROPERTY_NAME.test(name)).toBe(ABP_PROPERTY_NAME.test(name));
  });

  it('rejects a long bad name quickly', () => {
    const name = 'a'.repeat(5000) + '!';
    const start = performance.now();
    expect(PROPERTY_NAME.test(name)).toBe(false);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe('normalizeContentBody', () => {
  it.each([
    ['.ad { margin: 0; remove: true; }', '.ad {margin:0;remove:true;}'],
    ['.ad { broken; display: none; }', '.ad {display:none;}'],
    ['.ad { height: 1px !important }', '.ad {height:1px;}'],
    ['.ad\t{ display: none }', '.ad{ display: none }'],
    ['.ad', '.ad'],
  ])('normalizes %j like ABP', (body, normalized) => {
    expect(normalizeContentBody(body)).toBe(normalized);
  });
});

describe('action blocks through lintRawLine', () => {
  it.each([
    'example.com##.ad { broken; display: none; }',
    'example.com##.ad { color: red; color: #fff; }',
    'example.com##.ad\\{x\\}',
    'example.com#@#.ad { remove: true; }',
    'example.com#?#.ad:-abp-has(.x) { remove: true; }',
  ])('passes %s', line => {
    expect(lintRawLine(line, 0)).toHaveLength(0);
  });

  it.each([
    'example.com#@#.ad { color: red; }',
    'example.com#?#.ad:-abp-has(.x) { color: red; }',
  ])('errors on %s', line => {
    const results = lintRawLine(line, 0);
    expect(results.some(r => r.severity === 'error' && r.message.includes('filter_elemhide_invalid_inline_css'))).toBe(true);
  });
});

describe('action block review fixes', () => {
  it('keeps pseudo-class ranges on the raw line when the selector has a tab', () => {
    const line = 'example.com#?#di\tv:-abp-foo(x) { display:none }';
    const results = lintRawLine(line, 0);
    const unknown = results.find(r => r.message.includes(':-abp-foo'));
    expect(unknown).toBeDefined();
    expect(line.slice(unknown!.startCol, unknown!.endCol)).toBe(':-abp-foo');
  });

  it('marks the block brace ABP picks when the selector part holds a brace', () => {
    const line = 'example.com##a { {x; color: red }';
    const results = lintRawLine(line, 0);
    const rejected = results.find(r => r.message.includes('"color: red"'));
    expect(rejected).toBeDefined();
    expect(line.slice(rejected!.startCol)).toBe('{x; color: red }');
    expect(checkActionBlock('a { {x; display: none }', 0).selector).toBe('a {');
  });

  it.each(['example.com##div {color}', 'example.com#?#div {}'])('keeps ABP rejecting a block without a colon: %s', line => {
    expect(lintRawLine(line, 0).some(r => r.message.includes('filter_elemhide_invalid_inline_css'))).toBe(true);
  });

  it.each([
    ['example.com#?#div {content:{x}', '{content:{x}'],
    ['example.com##div { content: x{y }', '{ content: x{y }'],
  ])('says a "{" inside the block makes ABP read %s as a selector', (line, block) => {
    const results = lintRawLine(line, 0);
    expect(results).toHaveLength(1);
    expect(results[0].severity).toBe('error');
    expect(results[0].message).toBe('ABP reads the braces as part of the selector — an action block cannot contain "{"');
    expect(line.slice(results[0].startCol, results[0].endCol)).toBe(block);
  });

  it.each([
    ['many brace candidates', 'a {'.repeat(7000) + '}'],
    ['many colons', 'a {' + ': '.repeat(10000) + ';x}'],
    ['semicolons and braces', 'a { x:y; '.repeat(2500) + '}'],
  ])('normalizes %s in linear time', (_label, body) => {
    const start = performance.now();
    normalizeContentBody(body);
    expect(performance.now() - start).toBeLessThan(100);
  });
});

describe('tabs and quotes in hiding selectors (review round 2)', () => {
  it.each([
    ['example.com#?#div:-abp-\thas(.ad) { display:none }', 'div:-abp-has(.ad) { display:none }'],
    ['example.com##.ad:\t:before { display:none }', '.ad::before { display:none }'],
    ['example.com##.ad:\t:before', '.ad::before'],
  ])('reads %s as ABP does and says the tab is removed', (line, read) => {
    const results = lintRawLine(line, 0);
    expect(results).toHaveLength(1);
    expect(results[0].severity).toBe('warning');
    expect(results[0].message).toBe(`ABP removes tabs and other non-space whitespace and reads the selector as "${read}"`);
    expect(line.slice(results[0].startCol, results[0].endCol)).toBe('\t');
  });

  it('warns that a tab glues two selector parts together', () => {
    const results = lintRawLine('example.com##div\tspan', 0);
    expect(results.map(r => r.message)).toEqual(['ABP removes tabs and other non-space whitespace and reads the selector as "divspan"']);
  });

  it('accepts pseudo-class text inside a quoted attribute value', () => {
    expect(lintRawLine('example.com#?#div:-abp-has([title=":-abp-fake("]) { display:none }', 0)).toHaveLength(0);
  });

  it('still reports a real unknown pseudo-class outside quotes', () => {
    const line = 'example.com#?#div:-abp-fake(x) { display:none }';
    const results = lintRawLine(line, 0);
    expect(results).toHaveLength(1);
    expect(line.slice(results[0].startCol, results[0].endCol)).toBe(':-abp-fake');
  });
});
