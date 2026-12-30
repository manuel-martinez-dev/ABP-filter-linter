import { describe, it, expect } from 'vitest';
import { detectDoubleComma, detectDomainListEdges, detectSpacesInDomains, detectTrailingWhitespace, buildDuplicateKey, validateContentDomainEntries } from '../validators/syntax';
import { parseLine } from '../parser';

describe('detectDoubleComma', () => {
  it.each(['/foo,,bar##baz/', '/foo bar#$#baz/'])('ignores domain-like syntax in network patterns: %s', text => {
    expect(detectDoubleComma(text)).toBeNull();
    expect(detectSpacesInDomains(text)).toBeNull();
    expect(detectDomainListEdges(text)).toBeNull();
  });

  it('still checks options after a network pattern containing a content separator', () => {
    expect(detectDoubleComma('||example.com/path##ad$script,,image')).not.toBeNull();
  });
  it('returns null for valid line', () => {
    expect(detectDoubleComma('example.com##.ad')).toBeNull();
  });

  it('flags ,, in network options', () => {
    const result = detectDoubleComma('||ads.com^$script,,image');
    expect(result).not.toBeNull();
    expect(result!.severity).toBe('error');
    expect(result!.message).toContain(',,');
  });

  it('points to correct column in options', () => {
    const result = detectDoubleComma('||ads.com^$script,,image');
    expect(result!.startCol).toBe(17);
    expect(result!.endCol).toBe(19);
  });

  it('does not flag ,, in URL pattern before $', () => {
    expect(detectDoubleComma('src/*,,*/^$parameter')).toBeNull();
  });

  it('flags ,, in cosmetic domain list', () => {
    const result = detectDoubleComma('example.com,,website.com##.ad');
    expect(result).not.toBeNull();
    expect(result!.severity).toBe('error');
    expect(result!.startCol).toBe(11);
  });

  it('flags ,, in snippet domain list', () => {
    const result = detectDoubleComma('example.com,,website.com#$#log hello');
    expect(result).not.toBeNull();
    expect(result!.severity).toBe('error');
  });

  it('still flags ,, when the option list is malformed by it', () => {
    const result = detectDoubleComma('foo$image,,script');
    expect(result).not.toBeNull();
    expect(result!.startCol).toBe(9);
    expect(result!.endCol).toBe(11);
  });

  it('does not flag ,, inside a regex filter body', () => {
    expect(detectDoubleComma('/a,,b$/')).toBeNull();
  });
});

describe('detectSpacesInDomains', () => {
  it('flags space after comma in snippet domain list', () => {
    const result = detectSpacesInDomains('example.com, example.org,example.de#$#log hello');
    expect(result).not.toBeNull();
    expect(result!.severity).toBe('error');
    expect(result!.startCol).toBe(12);
    expect(result!.endCol).toBe(13);
  });

  it('flags space after comma in cosmetic domain list', () => {
    const result = detectSpacesInDomains('example.com, example.org##.ad');
    expect(result).not.toBeNull();
    expect(result!.startCol).toBe(12);
  });

  it('flags tab in domain list', () => {
    const result = detectSpacesInDomains('example.com,\texample.org##.ad');
    expect(result).not.toBeNull();
    expect(result!.startCol).toBe(12);
  });

  it('does not flag clean multi-domain cosmetic rule', () => {
    expect(detectSpacesInDomains('example.com,example.org##.ad')).toBeNull();
  });

  it('does not flag no-domain cosmetic rule', () => {
    expect(detectSpacesInDomains('##.ad')).toBeNull();
  });

  it('does not flag spaces inside snippet body', () => {
    expect(detectSpacesInDomains('example.com#$#log a b c')).toBeNull();
  });

  it('flags space around pipe in $domain= network option', () => {
    const result = detectSpacesInDomains('||ads.com^$script,domain=example.com| example.org');
    expect(result).not.toBeNull();
    expect(result!.severity).toBe('error');
    expect(result!.startCol).toBe(37);
  });

  it('does not flag clean $domain= network option', () => {
    expect(detectSpacesInDomains('||ads.com^$script,domain=example.com|example.org')).toBeNull();
  });

  it('does not flag network rule with no $domain= option', () => {
    expect(detectSpacesInDomains('||ads.com^$script,image')).toBeNull();
  });

  it('flags space before pipe in $domain= network option', () => {
    const result = detectSpacesInDomains('||ads.com^$script,domain=example.com |example.org');
    expect(result).not.toBeNull();
    expect(result!.severity).toBe('error');
    expect(result!.startCol).toBe(36);
  });

  it('flags space in $domain= on exception rule', () => {
    const result = detectSpacesInDomains('@@||ads.com^$domain=foo.com| bar.com');
    expect(result).not.toBeNull();
    expect(result!.severity).toBe('error');
    expect(result!.startCol).toBe(28);
  });

  it('flags space in $domain= on regex rule with $ in URL pattern', () => {
    // indexOf('$') would find the wrong $ inside the pattern and miss the space
    const result = detectSpacesInDomains('/ads\\.js$/$domain=a.com | b.com');
    expect(result).not.toBeNull();
    expect(result!.severity).toBe('error');
    expect(result!.startCol).toBe(23);
  });

  it('does not flag trailing whitespace as a space inside the domain list', () => {
    expect(detectSpacesInDomains('@@||afpssp.alimama.com^$domain=1905.com ')).toBeNull();
  });

  it('does not flag trailing whitespace after a multi-domain list', () => {
    expect(detectSpacesInDomains('@@/Notice.$script,stylesheet,domain=a.de|b.de ')).toBeNull();
  });

  it('still flags a genuine space inside the domain list', () => {
    const result = detectSpacesInDomains('||a.com^$domain=b.com| c.com');
    expect(result).not.toBeNull();
    expect(result!.message).toBe('Spaces are not allowed in domain list');
    expect(result!.startCol).toBe(22);
    expect(result!.endCol).toBe(23);
  });

  it('still flags a genuine space when the line also has trailing whitespace', () => {
    expect(detectSpacesInDomains('||a.com^$domain=b.com| c.com ')).not.toBeNull();
  });

  it('leaves a clean domain list alone', () => {
    expect(detectSpacesInDomains('||a.com^$domain=b.com|c.com')).toBeNull();
  });

  it('still flags a genuine space before a comma when domain= is not the last option', () => {
    const result = detectSpacesInDomains('||a.com^$domain=b.com ,script');
    expect(result).not.toBeNull();
    expect(result!.startCol).toBe(21);
    expect(result!.endCol).toBe(22);
  });
});

describe('detectTrailingWhitespace', () => {
  it('returns null for clean filter', () => {
    expect(detectTrailingWhitespace('example.com##iframe[src][style]')).toBeNull();
  });

  it('flags trailing spaces on cosmetic filter', () => {
    const result = detectTrailingWhitespace('example.com##iframe[src][style]  ');
    expect(result).not.toBeNull();
    expect(result!.severity).toBe('warning');
    expect(result!.startCol).toBe(31);
    expect(result!.endCol).toBe(33);
  });

  it('flags trailing space after semicolon in snippet filter', () => {
    const result = detectTrailingWhitespace('example.com#$#race stop; ');
    expect(result).not.toBeNull();
    expect(result!.startCol).toBe(24);
  });

  it('returns null for snippet filter ending with semicolon and no space', () => {
    expect(detectTrailingWhitespace('example.com#$#race stop;')).toBeNull();
  });

  it('still reports trailing whitespace on a line with a $domain= option', () => {
    expect(detectTrailingWhitespace('@@||afpssp.alimama.com^$domain=1905.com ')).not.toBeNull();
  });

  it('returns null for blank-only line', () => {
    expect(detectTrailingWhitespace('   ')).toBeNull();
  });

  it('flags trailing tab', () => {
    const result = detectTrailingWhitespace('example.com##.ad\t');
    expect(result).not.toBeNull();
    expect(result!.startCol).toBe(16);
  });

  it('does not flag spaces inside chained snippet body', () => {
    expect(detectTrailingWhitespace("foo.*#$#hide-if-matches-xpath './/div'; hide-if-matches-xpath './/span'")).toBeNull();
  });
});

describe('buildDuplicateKey', () => {
  const key = (line: string) => buildDuplicateKey(parseLine(line, 0));

  it('different domains produce different keys (no false-positive duplicate)', () => {
    expect(key('example.com##.ad')).not.toBe(key('website.com##.ad'));
  });

  it('identical filters produce the same key (duplicate detection still works)', () => {
    expect(key('example.com##.ad')).toBe(key('example.com##.ad'));
  });

  it('normalizes domain to lowercase', () => {
    expect(key('Example.COM##.ad')).toBe(key('example.com##.ad'));
  });

  it('normalizes multi-domain order', () => {
    expect(key('foo.com,example.com##.ad')).toBe(key('example.com,foo.com##.ad'));
  });

  it('handles no-domain cosmetic filter', () => {
    expect(key('##.ad')).toBe('##.ad');
  });

  it('includes domain for snippet filters', () => {
    expect(key('example.com#$#log hello')).not.toBe(key('website.com#$#log hello'));
  });

  it('includes domain for extended filters', () => {
    expect(key('example.com#?#div:-abp-has(.ad)')).not.toBe(key('other.com#?#div:-abp-has(.ad)'));
  });

  it('includes domain for hiding-exception filters', () => {
    expect(key('example.com#@#.ad')).not.toBe(key('other.com#@#.ad'));
  });

  it('returns full line for network rules', () => {
    expect(key('||ads.example.com^$script')).toBe('||ads.example.com^$script');
  });

  it('returns full line for exception rules', () => {
    expect(key('@@||x.com^$elemhide')).toBe('@@||x.com^$elemhide');
  });

  it('returns null for multi-snippet chains (deliberately skipped)', () => {
    expect(key('a.com#$#log a; log b')).toBeNull();
  });
});

describe('detectDomainListEdges', () => {
  it('returns null for a clean domain list', () => {
    expect(detectDomainListEdges('example.com,other.example##.ad')).toBeNull();
  });

  it('returns null for a generic filter with no domains', () => {
    expect(detectDomainListEdges('##.ad-banner')).toBeNull();
  });

  it('returns null for negated domains', () => {
    expect(detectDomainListEdges('~example.com##.ad')).toBeNull();
  });

  it('flags a trailing comma before the separator', () => {
    const result = detectDomainListEdges('example.com,other.example,#$#log x');
    expect(result).not.toBeNull();
    expect(result!.severity).toBe('error');
    expect(result!.startCol).toBe(25);
    expect(result!.endCol).toBe(26);
  });

  it('flags a leading comma', () => {
    const result = detectDomainListEdges(',example.com##.ad');
    expect(result).not.toBeNull();
    expect(result!.startCol).toBe(0);
  });

  it('flags a bare ~ entry between domains', () => {
    const result = detectDomainListEdges('example.com,~,other.example##.ad');
    expect(result).not.toBeNull();
    expect(result!.message).toContain('~');
  });

  it('flags a lone ~ as the whole domain list', () => {
    expect(detectDomainListEdges('~##.ad')).not.toBeNull();
  });

  it('flags a trailing ~ entry', () => {
    expect(detectDomainListEdges('example.com,~#?#div:-abp-has(.ad)')).not.toBeNull();
  });

  it('leaves ,, runs to detectDoubleComma', () => {
    expect(detectDomainListEdges('example.com,,other.example##.ad')).toBeNull();
    expect(detectDomainListEdges(',,example.com##.ad')).toBeNull();
  });

  it('returns null for network rules without a content separator', () => {
    expect(detectDomainListEdges('||ads.example.com^$script')).toBeNull();
  });

  it('returns null for exception rules with ",#" sequences in the pattern', () => {
    expect(detectDomainListEdges('@@/ads,##/$image')).toBeNull();
    expect(detectDomainListEdges('@@||example.com/banner,##300.gif')).toBeNull();
  });

  it('returns null for regex network rules with ",#" sequences', () => {
    expect(detectDomainListEdges('/ads,##/$image')).toBeNull();
  });

  it('returns null for |-anchored network rules with ",#" sequences', () => {
    expect(detectDomainListEdges('||example.com/a,##b^$script')).toBeNull();
  });
});

describe('validateContentDomainEntries', () => {
  it('flags a mid-label wildcard', () => {
    const results = validateContentDomainEntries('shop*.com##.ad-banner');
    expect(results).toHaveLength(1);
    expect(results[0].severity).toBe('error');
    expect(results[0].message).toContain('wildcard');
  });

  it('flags a bare single-* domain', () => {
    const results = validateContentDomainEntries('*##.ad');
    expect(results).toHaveLength(1);
    expect(results[0].severity).toBe('error');
  });

  it('flags a wildcard on a bare label in a multi-domain prefix', () => {
    const results = validateContentDomainEntries('site.com,site.net*##.ad-overlay');
    expect(results).toHaveLength(1);
    expect(results[0].message).toContain('site.net*');
  });

  it('flags a negated malformed wildcard, highlighting only the domain', () => {
    const results = validateContentDomainEntries('example.com,~shop*.com##.ad');
    expect(results).toHaveLength(1);
    expect(results[0].message).toContain('shop*.com');
    expect(results[0].startCol).toBe(13);
    expect(results[0].endCol).toBe(22);
  });

  it('flags a negated malformed wildcard with whitespace before the "~"', () => {
    const results = validateContentDomainEntries('example.com, ~shop*.com##.ad');
    expect(results).toHaveLength(1);
    expect(results[0].message).toContain('shop*.com');
    expect(results[0].startCol).toBe(14);
    expect(results[0].endCol).toBe(23);
    expect(detectSpacesInDomains('example.com, ~shop*.com##.ad')).not.toBeNull();
  });

  it('flags "?" in a domain entry', () => {
    const results = validateContentDomainEntries('example.com,bad?domain##.ad');
    expect(results).toHaveLength(1);
    expect(results[0].message).toContain('?');
  });

  it('flags each invalid entry on a line with two', () => {
    const results = validateContentDomainEntries('shop*.com,ba*r.com##.ad');
    expect(results).toHaveLength(2);
    expect(results[0].startCol).toBe(0);
    expect(results[0].endCol).toBe(9);
    expect(results[1].startCol).toBe(10);
    expect(results[1].endCol).toBe(18);
  });

  it.each([
    'example.com.*##.ad',
    'example.*##.ad',
    'example.com.*#?#div:-abp-contains(x)',
    'example.com.*#@#.ad',
    'example.com.*#$#log',
  ])('does not flag a legal trailing .* wildcard: %s', text => {
    expect(validateContentDomainEntries(text)).toHaveLength(0);
  });

  it('does not flag a legal wildcard followed by whitespace before the separator', () => {
    expect(validateContentDomainEntries('example.* ##.ad')).toHaveLength(0);
  });

  it('leaves empty/~-only entries to detectDomainListEdges', () => {
    expect(validateContentDomainEntries('example.com,,foo.com##.ad')).toHaveLength(0);
    expect(validateContentDomainEntries('example.com,~,foo.com##.ad')).toHaveLength(0);
  });

  it('leaves a clean multi-domain list alone', () => {
    expect(validateContentDomainEntries('example.com,foo.com##.ad')).toHaveLength(0);
  });

  it.each(['/foo,,bar##baz/', '/foo bar#$#baz/'])('ignores network/regex patterns: %s', text => {
    expect(validateContentDomainEntries(text)).toHaveLength(0);
  });

  it('does not flag a "!" domain-list line — it is not a content filter at all', () => {
    expect(validateContentDomainEntries('example.com,bad!!domain##.ad')).toHaveLength(0);
  });

  it.each(['shop*.com##', 'shop*.com## ', 'shop*.com##\t'])(
    'does not flag a wildcard domain on a line with an empty (or whitespace-only) body — not a content filter at all: %s',
    text => {
      expect(validateContentDomainEntries(text)).toHaveLength(0);
    }
  );

  it('does not flag a valid wildcard with internal whitespace — Filter.normalize strips it before the real engine sees it', () => {
    expect(validateContentDomainEntries('example. *##.ad')).toHaveLength(0);
    expect(validateContentDomainEntries('example.\t*##.ad')).toHaveLength(0);
    expect(detectSpacesInDomains('example. *##.ad')).not.toBeNull();
  });

  it('still flags a wildcard that stays malformed after whitespace is stripped', () => {
    const results = validateContentDomainEntries('exa mple*.com##.ad');
    expect(results).toHaveLength(1);
    expect(results[0].message).toContain('exa mple*.com');
  });
});

describe('domain-list checks on snippet exceptions (#@$#)', () => {
  it.each([
    ['a.com,,b.com#@$#log hi', detectDoubleComma],
    ['a.com,~,b.com#@$#log hi', detectDomainListEdges],
    ['example.com, foo.com#@$#log hi', detectSpacesInDomains],
  ])('flags %s', (line, detect) => {
    expect(detect(line)).not.toBeNull();
  });

  it('rejects an invalid wildcard as an error', () => {
    const results = validateContentDomainEntries('shop*.com#@$#log hi');
    expect(results).toEqual([expect.objectContaining({ severity: 'error', message: expect.stringContaining('shop*.com') })]);
  });

  it('accepts a trailing .* wildcard', () => {
    expect(validateContentDomainEntries('example.com.*#@$#log')).toEqual([]);
  });

  it('ignores commas and spaces inside the body', () => {
    expect(detectDoubleComma('example.com#@$#log a,,b')).toBeNull();
    expect(detectSpacesInDomains('example.com#@$#log a b c')).toBeNull();
  });

  it('finds the separator before a later ## in the body', () => {
    expect(detectSpacesInDomains('example.com#@$##ad')).toBeNull();
    expect(validateContentDomainEntries('/foo bar#@$#baz/')).toEqual([]);
  });
});

describe('buildDuplicateKey with semicolons', () => {
  it('keys a single command with a trailing semicolon', () => {
    const key = buildDuplicateKey(parseLine('rollingstone.com#$#tmp-cover-ads;', 0));
    expect(key).not.toBeNull();
    expect(buildDuplicateKey(parseLine('rollingstone.com#$#tmp-cover-ads;', 1))).toBe(key);
  });

  it('keys a single command with a quoted semicolon', () => {
    expect(buildDuplicateKey(parseLine("example.com#$#log 'a;b'", 0))).not.toBeNull();
  });

  it('still skips multi-command chains', () => {
    expect(buildDuplicateKey(parseLine('example.com#$#log a; log b', 0))).toBeNull();
  });
});
