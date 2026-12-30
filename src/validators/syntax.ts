import type { LintResult } from '../types';
import type { ParsedLine } from '../parser';
import { findOptionsSeparator, isRegexFilter, hasMalformedWildcard, normalizeNetworkBody } from './network';
import { splitSnippetChain } from './snippets';

export function detectSpacesInDomains(line: string): LintResult | null {
  // Cosmetic/snippet/extended/hiding-exception: check domain part before separator
  const sepMatch = line.match(/#(@\$|[@?$])?#/);
  if (sepMatch && sepMatch.index !== undefined && !/[/|@"!]/.test(line.slice(0, sepMatch.index))) {
    const domainPart = line.slice(0, sepMatch.index);
    if (!domainPart) return null;
    const spaceMatch = domainPart.match(/\s+/);
    if (!spaceMatch || spaceMatch.index === undefined) return null;
    return {
      message: 'Spaces are not allowed in domain list',
      severity: 'error',
      startCol: spaceMatch.index,
      endCol: spaceMatch.index + spaceMatch[0].length,
    };
  }

  // Network rules: check $domain= option value
  const prefix = line.startsWith('@@') ? 2 : 0;
  const body = line.slice(prefix).trimEnd();
  const { text, rawIndex } = normalizeNetworkBody(body);
  const dollarIdx = findOptionsSeparator(text);
  if (dollarIdx === -1) return null;
  let start = dollarIdx + 1;
  for (const option of text.slice(start).split(',')) {
    const end = start + option.length;
    const eq = option.indexOf('=');
    if (eq !== -1 && option.slice(0, eq).replace(/^~/, '').toLowerCase() === 'domain') {
      const valueStart = rawIndex[start + eq] + 1;
      const valueEnd = end < text.length ? rawIndex[end] : body.length;
      const spaceMatch = body.slice(valueStart, valueEnd).match(/\s+/);
      if (!spaceMatch || spaceMatch.index === undefined) return null;
      return {
        message: 'Spaces are not allowed in domain list',
        severity: 'error',
        startCol: prefix + valueStart + spaceMatch.index,
        endCol: prefix + valueStart + spaceMatch.index + spaceMatch[0].length,
      };
    }
    start = end + 1;
  }

  return null;
}

export function detectDoubleComma(line: string): LintResult | null {
  // For cosmetic/snippet rules: only check domain part (before the separator)
  const cosmeticMatch = line.match(/#(@\$|[@?$])?#/);
  if (cosmeticMatch && cosmeticMatch.index !== undefined && !/[/|@"!]/.test(line.slice(0, cosmeticMatch.index))) {
    const domainPart = line.slice(0, cosmeticMatch.index);
    const col = domainPart.indexOf(',,');
    if (col === -1) return null;
    return { message: 'Double comma ",," is invalid syntax', severity: 'error', startCol: col, endCol: col + 2 };
  }

  // For network rules: only check options part (after $) — not the URL pattern
  let dollarIdx = findOptionsSeparator(line);
  if (dollarIdx === -1 && !isRegexFilter(line)) {
    // malformed options (e.g. ",,") won't match the option shape — fall back to first "$"
    dollarIdx = line.indexOf('$');
  }
  if (dollarIdx !== -1) {
    const optionsPart = line.slice(dollarIdx);
    const col = optionsPart.indexOf(',,');
    if (col === -1) return null;
    return { message: 'Double comma ",," is invalid syntax', severity: 'error', startCol: dollarIdx + col, endCol: dollarIdx + col + 2 };
  }

  return null;
}

export function validateContentDomainEntries(line: string): LintResult[] {
  const sepMatch = line.match(/#(@\$|[@?$])?#/);
  if (!sepMatch || sepMatch.index === undefined) return [];
  if (line.slice(sepMatch.index + sepMatch[0].length).trim() === '') return [];
  const domainPart = line.slice(0, sepMatch.index);
  if (!domainPart || /[/|@"!]/.test(domainPart)) return [];

  const results: LintResult[] = [];
  let cursor = 0;
  for (const rawEntry of domainPart.split(',')) {
    const entryStart = cursor;
    cursor += rawEntry.length + 1;

    const trimmed = rawEntry.trim();
    if (trimmed === '') continue;
    const leadingWsOuter = rawEntry.length - rawEntry.trimStart().length;

    const withoutTilde = trimmed.startsWith('~') ? trimmed.slice(1) : trimmed;
    const tildeLen = trimmed.length - withoutTilde.length;

    const bare = withoutTilde.trimStart();
    if (bare === '') continue;
    const innerLeadingWs = withoutTilde.length - bare.length;

    const bareStart = entryStart + leadingWsOuter + tildeLen + innerLeadingWs;
    const bareEnd = bareStart + bare.length;

    const normalized = bare.replace(/\s+/g, '');
    if (normalized.includes('?')) {
      results.push({ message: `Domain "${bare}" must not contain "?"`, severity: 'error', startCol: bareStart, endCol: bareEnd });
    } else if (hasMalformedWildcard(normalized)) {
      results.push({ message: `Invalid wildcard in domain "${bare}" — only a single trailing ".*" is allowed`, severity: 'error', startCol: bareStart, endCol: bareEnd });
    }
  }
  return results;
}

/** Empty or "~"-only entries in a content-filter domain list */
export function detectDomainListEdges(line: string): LintResult | null {
  const trimmed = line.trimStart();
  // @@, |, and /regex/ lines are network rules — a "#<sep>" there is pattern text, not a separator
  if (trimmed.startsWith('@@') || trimmed.startsWith('|') || trimmed.startsWith('/')) return null;
  const sepMatch = line.match(/#(@\$|[@?$])?#/);
  if (!sepMatch || sepMatch.index === undefined) return null;
  const domainPart = line.slice(0, sepMatch.index);
  if (/[/|@"!]/.test(domainPart)) return null;
  if (!domainPart) return null;

  const m = /(^|,)~?(,|$)/.exec(domainPart);
  if (!m || m.index === undefined) return null;
  // ",," runs belong to detectDoubleComma
  if (m[0] === ',,') return null;
  if (m[0].endsWith(',') && domainPart[m.index + m[0].length] === ',') return null;

  return {
    message: 'Empty or "~"-only entry in domain list',
    severity: 'error',
    startCol: m.index,
    endCol: m.index + m[0].length,
  };
}

export function detectTrailingWhitespace(line: string): LintResult | null {
  if (!line.trim()) return null;
  const trimmed = line.trimEnd();
  if (trimmed.length === line.length) return null;
  return {
    message: 'Trailing whitespace',
    severity: 'warning',
    startCol: trimmed.length,
    endCol: line.length,
  };
}

/** Key for duplicate detection; null for multi-snippet chains (deliberately skipped) */
export function buildDuplicateKey(parsed: ParsedLine): string | null {
  if (parsed.type === 'snippet' && splitSnippetChain(parsed.body).length > 1) return null;
  return parsed.separator && parsed.type !== 'exception'
    ? `${parsed.domains.map(d => d.toLowerCase()).sort().join(',')}${parsed.separator}${parsed.body}`
    : parsed.raw.trim();
}
