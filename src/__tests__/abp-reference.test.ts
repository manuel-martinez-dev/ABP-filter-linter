import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, it, expect } from 'vitest';
import { normalizeNetworkBody } from '../validators/network';
import { normalizeContentBody } from '../validators/action-block';
import { stripNonSpaceWhitespace } from '../validators/utils';
import { splitSnippetChain } from '../validators/snippets';
import { lintRawLine } from '../validators/lint-line';
import { parseLine } from '../parser';

const CONTENT_FILTER = /^([^/|@"!]*?)#(@\$|[@?$])?#(.+)$/;
const FILTER_OPTIONS = /\$(~?[\w-]+(?:=[^,]*)?(?:,~?[\w-]+(?:=[^,]*)?)*)$/;

function abpNormalize(text: string, dontSanitize = false): string {
  if (text === '') {
    return text;
  }
  text = text.replace(/[^\S ]+/g, '');
  const removeSpaces = (s: string) => s.replace(/ +/g, '');
  const trimSpaces = (action: string) => {
    if (!action.includes(':')) {
      return '';
    }
    let [key, value] = action.split(':');
    value = value.replace('!important', '');
    return key.trimStart().trimEnd() + ':' + value.trimStart().trimEnd() + ';';
  };
  const formatInnerCurlyBraceText = (actionBody: string) => {
    const actions = actionBody.split(';');
    let formatted = '';
    for (const action of actions) {
      if (!action) {
        continue;
      }
      formatted += trimSpaces(action);
    }
    return formatted;
  };
  if (dontSanitize) {
    return text.trim();
  }
  if (!text.includes(' ')) {
    return text;
  }
  if (/^ *!/.test(text)) {
    return text.trim();
  }
  if (CONTENT_FILTER.test(text)) {
    const elemhideWithTrailingBracesMatches = /^(.*?)(#[@?]?#)(.*) +\{( *.* *: *[^;]+ *(;)? *)\} *$/.exec(text);
    if (elemhideWithTrailingBracesMatches) {
      const [, domains, separator, body, textInsideCurlyBraces] = elemhideWithTrailingBracesMatches;
      return removeSpaces(domains) +
        separator +
        body.trim() +
        ' {' +
        formatInnerCurlyBraceText(textInsideCurlyBraces) +
        '}';
    }
    const [, domains, separator, body] = /^(.*?)(#(?:@\$|[@?$])?#?)(.*)$/.exec(text)!;
    return removeSpaces(domains) + separator + body.trim();
  }
  const strippedText = removeSpaces(text);
  if (!strippedText.includes('$') || !/\b(csp|header|addheader)=/i.test(strippedText)) {
    return strippedText;
  }
  const optionsMatch = FILTER_OPTIONS.exec(strippedText);
  if (!optionsMatch) {
    return strippedText;
  }
  const beforeOptions = strippedText.substring(0, optionsMatch.index);
  let strippedDollarIndex = -1;
  let dollarIndex = -1;
  do {
    strippedDollarIndex = beforeOptions.indexOf('$', strippedDollarIndex + 1);
    dollarIndex = text.indexOf('$', dollarIndex + 1);
  } while (strippedDollarIndex != -1);
  const optionsText = text.substring(dollarIndex + 1);
  const options = optionsText.split(',');
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    const optionMatch = /^ *(c *s *p|h *e *a *d *e *r|a *d *d *h *e *a *d *e *r) *=/i.exec(option);
    if (optionMatch) {
      options[i] = removeSpaces(optionMatch[0]) +
        option.substring(optionMatch[0].length).trim().replace(/ +/g, ' ');
    } else {
      options[i] = removeSpaces(option);
    }
  }
  return beforeOptions + '$' + options.join();
}

const singleCharacterEscapes = new Map([['n', '\n'], ['r', '\r'], ['t', '\t']]);

function abpParseScript(script: string): string[][] {
  const tree: string[][] = [];
  let escape = false;
  let withinQuotes = false;
  let unicodeEscape: string | null = null;
  let quotesClosed = false;
  let call: string[] = [];
  let argument = '';
  for (const character of script.trim() + ';') {
    const afterQuotesClosed = quotesClosed;
    quotesClosed = false;
    if (unicodeEscape != null) {
      unicodeEscape += character;
      if (unicodeEscape.length == 4) {
        const codePoint = parseInt(unicodeEscape, 16);
        if (!isNaN(codePoint)) {
          argument += String.fromCodePoint(codePoint);
        }
        unicodeEscape = null;
      }
    } else if (escape) {
      escape = false;
      if (character == 'u') {
        unicodeEscape = '';
      } else {
        argument += singleCharacterEscapes.get(character) || character;
      }
    } else if (character == '\\') {
      escape = true;
    } else if (character == "'") {
      withinQuotes = !withinQuotes;
      if (!withinQuotes) {
        quotesClosed = true;
      }
    } else if (withinQuotes || character != ';' && !/\s/.test(character)) {
      argument += character;
    } else {
      if (argument || afterQuotesClosed) {
        call.push(argument);
        argument = '';
      }
      if (character == ';' && call.length > 0) {
        tree.push(call);
        call = [];
      }
    }
  }
  return tree;
}

function generator(seed: number) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)];
  const repeat = (min: number, max: number, part: () => string, join = '') =>
    Array.from({ length: min + Math.floor(next() * (max - min + 1)) }, part).join(join);
  return { next, pick, repeat };
}

describe('network normalization matches ABP 4.56.1 normalize', () => {
  const { pick, repeat } = generator(7);
  const pieces = ['a', 'b', 'x.com', '/', '^', '|', '$', ',', '=', ' ', '  ', '\t', 'é', '\u{1F600}', ':', '~',
    'csp=', 'header=', 'addheader=', 'script', 'domain=', "'none'", 'x-a:b'];
  const bodies = [
    '||example.com^$csp=img-src https://assets.test/\u{1F600},script',
    '||example.com^$collapse ,script',
    '||example.com^$addheader =broken,document',
    '||example.com^$addheader=x-cost:abc$domain=foo bar',
    ...Array.from({ length: 4000 }, () => '||' + repeat(1, 14, () => pick(pieces))),
  ].filter(body => !body.includes('#'));

  it('gives the same text and a faithful source map', () => {
    const mismatches: string[] = [];
    for (const body of bodies) {
      const { text, rawIndex } = normalizeNetworkBody(body);
      const mapped = rawIndex.every((raw, k) => body[raw] === text[k] && (k === 0 || raw > rawIndex[k - 1]));
      if (text !== abpNormalize(body) || rawIndex.length !== text.length || !mapped) mismatches.push(body);
    }
    expect(mismatches).toEqual([]);
  });
});

describe('hiding body normalization matches ABP 4.56.1 normalize', () => {
  const { pick, repeat } = generator(11);
  const pieces = ['a', '.ad', 'div', ' ', '  ', '\t', '{', '}', ':', ';', 'color', 'none', '!important',
    'é', '\u{1F600}', '"', "'", '[x="{"]', '\\{'];

  it.each(['##', '#@#', '#?#'])('gives ABP\'s body for %s filters', separator => {
    const mismatches: string[] = [];
    for (let n = 0; n < 4000; n++) {
      const body = repeat(1, 12, () => pick(pieces));
      const line = `example.com${separator}${body}`;
      if (!CONTENT_FILTER.test(line)) continue;
      const ours = normalizeContentBody(stripNonSpaceWhitespace(body).text);
      const abp = abpNormalize(line).slice(`example.com${separator}`.length);
      if (ours !== abp) mismatches.push(body);
    }
    expect(mismatches).toEqual([]);
  });
});

describe('snippet tokenization matches ABP 4.56.1 parseScript', () => {
  const { next, pick, repeat } = generator(23);
  const wordChars = ['a', 'b', 'z', '0', '9', '.', ':', '-', '_', 'é', '\u{1F600}', '\\n', '\\t', '\\x', '\\\\',
    "\\\'", '\\;', '\\u0041', '\\u00e9', '\\ ', 'a/b'];
  const plainChars = ['a', 'b', 'z', '0', '.', 'é', '\\.', '\\ ', '\\;'];
  const quotedChars = [...wordChars, ' ', ';', '\t', '"', '#', '/'];
  const separators = [' ', '  ', '\t', ' \t ', '\t\t '];
  const classes = {
    slashLiteral: () => '/' + repeat(1, 5, () => pick(plainChars)),
    closedRegex: () => '/' + repeat(1, 5, () => pick(plainChars)) + '/' + pick(['', 'i', 'g']),
    spacedRegex: () => '/' + repeat(1, 3, () => pick(plainChars)) + ' ' + repeat(1, 3, () => pick(plainChars)) + '/',
    quoted: () => "'" + repeat(0, 6, () => pick(quotedChars)) + "'",
    bare: () => repeat(1, 6, () => pick(wordChars)),
  };
  const kinds = Object.keys(classes) as Array<keyof typeof classes>;
  const command = () => {
    const name = pick(['hide-if-contains', 'log', 'abort-on-property-read', 'json-prune', 'race']);
    const args = repeat(0, 4, () => pick(separators) + classes[pick(kinds)]());
    return (next() < 0.15 ? "'" + name + "'" : name) + args + (next() < 0.15 ? '\\ ' : '');
  };
  const body = () => repeat(1, 3, command, pick(['; ', ';', ' ; ', ';\t']));
  const coverage = {
    slashLiteral: /(^|[ \t])\/[^/ ;\t']*([ ;\t]|$)/,
    closedRegex: /(^|[ \t])\/[^/ ;'\t]+\/[ig]?([ ;\t]|$)/,
    spacedRegex: /(^|[ \t])\/[^/ ;'\t]+ [^/ ;'\t]+\//,
    escapedSpaceBeforeSeparator: /\\ ;/,
    quotedName: /(^|; ?|;\t| ; )'[a-z-]+'/,
  };

  it('reads the same commands and arguments, or says why not', () => {
    const counts = Object.fromEntries(Object.keys(coverage).map(k => [k, 0])) as Record<keyof typeof coverage, number>;
    const unexplained: Array<{ body: string; ours: string[][]; abp: string[][] }> = [];
    for (let n = 0; n < 4000; n++) {
      const b = body();
      for (const [k, re] of Object.entries(coverage)) if (re.test(b)) counts[k as keyof typeof coverage]++;
      const line = `example.com#$#${b}`;
      const abp = abpParseScript(abpNormalize(line).slice('example.com#$#'.length));
      const ours = splitSnippetChain(stripNonSpaceWhitespace(parseLine(line, 0).body).text)
        .map(call => [call.name, ...(call.runtimeArgs ?? call.args).map(arg => arg ?? '\u0000')]);
      if (JSON.stringify(ours) === JSON.stringify(abp)) continue;
      if (lintRawLine(line, 0).some(r => r.message.startsWith('ABP splits'))) continue;
      unexplained.push({ body: b, ours, abp });
    }
    expect(unexplained.slice(0, 5)).toEqual([]);
    for (const [k, count] of Object.entries(counts)) expect(count, k).toBeGreaterThan(100);
  });
});

describe('code review round 3 fixes', () => {
  const run = (line: string) => lintRawLine(line, 0);
  const span = (line: string, r: { startCol: number; endCol: number }) => line.slice(r.startCol, r.endCol);

  it('keeps supplementary characters in network filters', () => {
    expect(normalizeNetworkBody('abcd\u{1F600}').text).toBe('abcd\u{1F600}');
    expect(run('||example.com^$csp=img-src https://assets.test/\u{1F600},script')).toHaveLength(0);
    const line = '||example.com^$csp=img-src \u{1F600} x,collapse';
    const results = run(line);
    expect(results.map(r => r.message)).toEqual(['Unknown modifier "collapse"']);
    expect(span(line, results[0])).toBe('collapse');
  });

  it('gives a live rule escape advice but leaves its exception alone', () => {
    const live = String.raw`example.com#$#replace-fetch-request /\d/ xx`;
    const exception = String.raw`example.com#@$#replace-fetch-request /\d/ xx`;
    expect(run(live).some(r => r.message.includes('loses its backslash'))).toBe(true);
    expect(run(exception)).toHaveLength(0);
    const command = (body: string) => splitSnippetChain(body).map(c => [c.name, ...(c.runtimeArgs ?? [])]);
    expect(command(String.raw`replace-fetch-request /\d/ xx`)).toEqual(abpParseScript(String.raw`replace-fetch-request /\d/ xx`));
  });

  it.each([
    ['/ads/$addheader=broken/', '"addheader" value must be'],
    ['/ads/$collapse=/', 'Unknown modifier "collapse"'],
  ])('finds the options of %s before treating it as a regex', (line, message) => {
    expect(run(line).some(r => r.severity === 'error' && r.message.includes(message))).toBe(true);
  });

  it.each([
    '||example.com^$addheader=x-cost:abc$domain=foo bar',
    '||example.com^$csp=img-src https://a.test/$domain=x y',
    '/ads$/',
    '/ads$/$image',
  ])('does not read option values as a domain list: %s', line => {
    expect(run(line)).toHaveLength(0);
  });

  it('still flags spaces in a real domain list', () => {
    const line = '||example.com^$domain=foo bar.com';
    const results = run(line);
    expect(results.some(r => r.message === 'Spaces are not allowed in domain list' && span(line, r) === ' ')).toBe(true);
  });

  it('reads a tab-glued snippet name as ABP does', () => {
    const results = run('example.com#$#abort-on-property-read\tads');
    expect(results.some(r => r.message.startsWith('Unknown snippet "abort-on-property-readads"'))).toBe(true);
    expect(results.some(r => r.message.includes('reads the snippet as "abort-on-property-readads"'))).toBe(true);
  });

  it('does not invent an argument from a tab inside a word', () => {
    const results = run('example.com#$#abort-on-property-read ad\ts');
    expect(results.map(r => r.message)).toEqual(['ABP removes tabs and other non-space whitespace and reads the snippet as "abort-on-property-read ads"']);
  });

  it('keeps an escaped \\t apart from a real tab', () => {
    expect(run(String.raw`example.com#$#abort-on-property-read 'a\tb'`)).toHaveLength(0);
  });

  it('accepts a demarcator inside a quoted attribute value', () => {
    expect(run(`example.com#$#prevent-listener click handler '[data-marker="^^sh^^"]'`)).toHaveLength(0);
    expect(run("example.com#$#prevent-listener click handler '.x^^sh^^.y'")[0].message).toContain('demarcators are not CSS');
  });

  it('skips quoted text when checking :-abp-has() arguments', () => {
    expect(run('example.com#?#div[title=":-abp-has(])"]')).toHaveLength(0);
    const line = 'example.com#?#div[title=":-abp-has(])"]:-abp-has([invalid)';
    const malformed = run(line).filter(r => r.message.startsWith('Malformed :-abp-has() selector'));
    expect(malformed).toHaveLength(1);
    expect(span(line, malformed[0])).toBe('[invalid');
  });

  it.each(['##  a', '#@#  a'])('measures the generic body ABP parses in %s', line => {
    expect(run(line).some(r => r.message.startsWith('Generic content filter body must be at least 3 characters'))).toBe(true);
  });

  it('keeps a domain-qualified one-character selector clean', () => {
    expect(run('example.com##  a')).toHaveLength(0);
  });

  it('excludes developer files from the package', () => {
    const ignored = readFileSync(resolve(__dirname, '../../.vscodeignore'), 'utf8').split(/\r?\n/);
    expect(ignored).toEqual(expect.arrayContaining(['src/**', 'node_modules/**', '.github/**']));
  });
});

describe('quote checks after the round 3 review', () => {
  const run = (line: string) => lintRawLine(line, 0);

  it('warns on an unclosed quote in an exception, which ABP parses to no command', () => {
    expect(abpParseScript("hide-if-contains 'a b div")).toEqual([]);
    expect(run("example.com#@$#hide-if-contains 'a b div").map(r => r.message)).toEqual(['Unclosed single quote in snippet arguments']);
  });

  it('keeps the mid-token quote check on exceptions', () => {
    expect(run("example.com#@$#log ab'c d'e").some(r => r.message.startsWith('Quote in the middle of an argument'))).toBe(true);
  });

  it.each(["example.com#$#'abort-on-property-read' x", "example.com#$#'race' start; hide-if-contains a .b; race stop"])(
    'accepts a quoted command name at the start of the body: %s', line => {
      expect(run(line).some(r => r.message.startsWith('Quote in the middle of an argument'))).toBe(false);
    });

  it('still flags a quote right after an escaped character', () => {
    expect(run(String.raw`example.com#$#abort-on-property-read a\x'b'`).some(r => r.message.startsWith('Quote in the middle of an argument'))).toBe(true);
  });
});

describe('code review round 4 regressions', () => {
  const run = (line: string) => lintRawLine(line, 0);
  const span = (line: string, r: { startCol: number; endCol: number }) => line.slice(r.startCol, r.endCol);
  const commands = (body: string) => splitSnippetChain(body).map(c => [c.name, ...(c.runtimeArgs ?? [])]);

  it('reads both commands after an unterminated slash value, with no separator advice', () => {
    const body = 'override-property-read foo /ads; abort-on-property-read window.ad';
    expect(commands(body)).toEqual(abpParseScript(body));
    expect(run(`example.com#$#${body}`)).toHaveLength(0);
  });

  it('flags the unknown command after an unterminated slash value in an exception', () => {
    const line = 'example.com#@$#override-property-read foo /ads; does-not-exist';
    const results = run(line);
    expect(results).toHaveLength(1);
    expect(results[0].message).toMatch(/^Unknown snippet "does-not-exist"/);
    expect(span(line, results[0])).toBe('does-not-exist');
  });

  it('keeps race stop after an unterminated slash value', () => {
    const body = 'race start; hide-if-contains /ads .ad; race stop';
    expect(commands(body)).toEqual(abpParseScript(body));
    expect(run(`example.com#$#${body}`)).toHaveLength(0);
  });

  it('still explains a regex genuinely cut by ";"', () => {
    const line = 'example.com#$#hide-if-contains /ad;s/ .ad';
    expect(run(line).some(r => r.message.startsWith('ABP splits the snippet chain'))).toBe(true);
  });

  it('keeps an escaped space before ";"', () => {
    const body = String.raw`abort-on-property-read ad\ ; abort-on-property-read next`;
    expect(commands(body)).toEqual([['abort-on-property-read', 'ad '], ['abort-on-property-read', 'next']]);
    expect(commands(body)).toEqual(abpParseScript(body));
    expect(run(`example.com#$#${body}`)).toHaveLength(0);
    expect(run(`example.com#@$#${body}`)).toHaveLength(0);
  });

  it.each([
    "example.com#$#prevent-listener click handler ':is(.ok,^^sh^^)'",
    "example.com#$#prevent-listener click handler ':is(.ok)/*^^sh^^*/'",
  ])('accepts a demarcator the browser never sees: %s', line => {
    expect(run(line)).toHaveLength(0);
  });

  it('still rejects a bare demarcator', () => {
    expect(run("example.com#$#prevent-listener click handler '.ok^^sh^^.other'")[0].message).toContain('demarcators are not CSS');
  });

  it.each([
    ["example.com#$#'race' finish", "'race'"],
    [String.raw`example.com#$#r\ace finish`, String.raw`r\ace`],
  ])('underlines the whole command name in %s', (line, name) => {
    const [result] = run(line);
    expect(result.message).toBe('"race finish" without a matching "race start"');
    expect(span(line, result)).toBe(name);
  });
});

describe('round 4 review follow-up', () => {
  const run = (line: string) => lintRawLine(line, 0);

  it.each([
    'example.com#$#hide-if-contains /promo;hide-if-matches-xpath //div[@id="ad"]',
    `example.com#$#abort-current-inline-script document.write /ads;hide-if-contains promo 'a[href^="/out"]'`,
  ])('gives no split advice to a valid chain: %s', line => {
    expect(run(line).some(r => r.message.startsWith('ABP splits the snippet chain'))).toBe(false);
  });

  it.each([
    String.raw`example.com#@$#abort-on-property-read a\u00`,
    String.raw`example.com#@$#abort-on-property-read \u12; abort-on-property-read b`,
  ])('reports an incomplete \\u escape in an exception: %s', line => {
    expect(run(line).some(r => r.severity === 'error' && r.message.startsWith('Invalid escape'))).toBe(true);
  });
});
