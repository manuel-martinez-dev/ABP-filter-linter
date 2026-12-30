import { parseLine } from '../parser';
import type { ParsedLine } from '../parser';
import type { LintResult } from '../types';
import { danglingEscapeFinding, splitSnippetChain, validateSnippetCall, validateSnippetChain, validateSnippetBody, detectDuplicateCalls, detectUnquotedRegexBreaks, detectLostRegexEscapes, detectDoubleQuotedArgs, snippetChainRequiresDomain } from './snippets';
import { detectDoubleComma, detectDomainListEdges, detectSpacesInDomains, detectTrailingWhitespace, validateContentDomainEntries } from './syntax';
import { detectRepair, remapColumns, TYPE_NAMES, detectDamagedNetworkPattern, hasPatternShapeFinding, indentOf } from './damaged-content';
import { isRestrictedByDomain, domainScope, mapToRaw, stripNonSpaceWhitespace } from './utils';
import { normalizeNetworkBody, validateNetworkRule } from './network';
import { checkEmptyBody, checkGenericBodyLength, validateCosmeticSelector } from './cosmetic';
import { validateExtendedSelector } from './extended';

function domainRequiredError(parsed: ParsedLine): LintResult {
  const sep = parsed.separator;
  return {
    message: `"${sep}" filter must have a non-negated domain with a dot (e.g. example.com${sep}...)`,
    severity: 'error',
    startCol: 0,
    endCol: parsed.raw.length,
  };
}

function exceptionScopeWarning(parsed: ParsedLine): LintResult | null {
  const scope = domainScope(parsed.domains);
  if (scope === 'scoped') return null;
  return {
    message: scope === 'global'
      ? 'Snippet exception has no domain — it disables this command on every site, in every subscribed list'
      : 'Snippet exception has only excluded domains — it disables this command on every site except those',
    severity: 'warning',
    startCol: 0,
    endCol: parsed.raw.length,
  };
}

function strippedWhitespaceWarning(parsed: ParsedLine, text: string, reads: string): LintResult | null {
  if (text.length === parsed.body.length) return null;
  let first = -1;
  let last = -1;
  for (let i = 0; i < parsed.body.length; i++) {
    if (!/[^\S ]/.test(parsed.body[i])) continue;
    if (first === -1) first = i;
    last = i;
  }
  return {
    message: `ABP removes tabs and other non-space whitespace and reads the ${reads} as "${text}"`,
    severity: 'warning',
    startCol: parsed.bodyOffset + first,
    endCol: parsed.bodyOffset + last + 1,
  };
}

export function lintLine(parsed: ParsedLine): LintResult[] {
  const results: LintResult[] = [];

  if (parsed.type === 'extended' && parsed.body.trim() && !isRestrictedByDomain(parsed.domains)) {
    results.push(domainRequiredError(parsed));
  }

  if (parsed.type === 'snippet') {
    const { text, rawIndex } = stripNonSpaceWhitespace(parsed.body);
    const calls = splitSnippetChain(text);
    if (!isRestrictedByDomain(parsed.domains) && snippetChainRequiresDomain(calls)) {
      results.push(domainRequiredError(parsed));
    }
    const found: LintResult[] = [
      ...validateSnippetBody(text, 0),
      ...validateSnippetChain(calls, 0),
      ...detectDuplicateCalls(calls, 0),
      ...detectUnquotedRegexBreaks(text, calls, 0),
      ...detectLostRegexEscapes(text, calls, 0),
      ...detectDoubleQuotedArgs(text, calls, 0),
      ...calls.flatMap(call => validateSnippetCall(call, 0)),
    ];
    const dangling = danglingEscapeFinding(text, 0);
    if (dangling) found.push(dangling);
    results.push(...mapToRaw(found, rawIndex, parsed.bodyOffset, parsed.body.length));
    const glued = strippedWhitespaceWarning(parsed, text, 'snippet');
    if (glued) results.push(glued);
  }

  if (parsed.type === 'snippet-exception') {
    const { text, rawIndex } = stripNonSpaceWhitespace(parsed.body);
    const emptyBody = checkEmptyBody(text, parsed.separator, 0);
    const found: LintResult[] = [];
    if (emptyBody) {
      found.push(emptyBody);
    } else {
      const calls = splitSnippetChain(text);
      found.push(...validateSnippetBody(text, 0), ...detectDuplicateCalls(calls, 0), ...calls.flatMap(call => validateSnippetCall(call, 0, true)));
      const dangling = danglingEscapeFinding(text, 0);
      if (dangling) found.push(dangling);
      const scopeWarning = exceptionScopeWarning(parsed);
      if (scopeWarning) results.push(scopeWarning);
    }
    results.push(...mapToRaw(found, rawIndex, parsed.bodyOffset, parsed.body.length));
    const glued = strippedWhitespaceWarning(parsed, text, 'snippet');
    if (glued) results.push(glued);
  }

  if (parsed.type === 'network' || parsed.type === 'exception') {
    const { text, rawIndex } = normalizeNetworkBody(parsed.body);
    const found = validateNetworkRule(text, parsed.type === 'exception', 0);
    results.push(...mapToRaw(found, rawIndex, parsed.bodyOffset, parsed.body.length));
  }

  if (parsed.type === 'cosmetic' || parsed.type === 'hiding-exception') {
    const { text, rawIndex } = stripNonSpaceWhitespace(parsed.body);
    const found: LintResult[] = [];
    const emptyBody = checkEmptyBody(text, parsed.separator, 0);
    if (emptyBody) {
      found.push(emptyBody);
    } else {
      const tooGeneric = checkGenericBodyLength(parsed.domains, text, 0);
      if (tooGeneric) found.push(tooGeneric);
    }
    found.push(...validateCosmeticSelector(text, 0));
    results.push(...mapToRaw(found, rawIndex, parsed.bodyOffset, parsed.body.length));
    const glued = strippedWhitespaceWarning(parsed, text, 'selector');
    if (glued) results.push(glued);
  }

  if (parsed.type === 'extended') {
    const { text, rawIndex } = stripNonSpaceWhitespace(parsed.body);
    const found: LintResult[] = [];
    const emptyBody = checkEmptyBody(text, parsed.separator, 0);
    if (emptyBody) found.push(emptyBody);
    found.push(...validateExtendedSelector(text, 0));
    results.push(...mapToRaw(found, rawIndex, parsed.bodyOffset, parsed.body.length));
    const glued = strippedWhitespaceWarning(parsed, text, 'selector');
    if (glued) results.push(glued);
  }

  return results;
}

function domainListFindings(raw: string): LintResult[] {
  const indent = indentOf(raw);
  const line = raw.slice(indent);
  const results = [detectDoubleComma(line), detectDomainListEdges(line), detectSpacesInDomains(line)]
    .filter((r): r is LintResult => r !== null);
  return [...results, ...validateContentDomainEntries(line)]
    .map(r => ({ ...r, startCol: r.startCol + indent, endCol: r.endCol + indent }));
}

function originalReading(parsed: ParsedLine, withSafetyNet: boolean): LintResult[] {
  const results = [...domainListFindings(parsed.raw), ...lintLine(parsed)];
  if (parsed.type !== 'network' || !withSafetyNet || hasPatternShapeFinding(results)) return results;
  const damaged = detectDamagedNetworkPattern(parsed);
  if (damaged) results.push(damaged);
  return results;
}

function dedupe(results: LintResult[]): LintResult[] {
  const seen = new Set<string>();
  return results.filter(r => {
    const key = `${r.severity}|${r.startCol}|${r.endCol}|${r.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function validateInterpretation(parsed: ParsedLine): LintResult[] {
  const repair = detectRepair(parsed);
  if (repair && repair.tier !== 'hint') {
    const repaired = parseLine(repair.repairedRaw, parsed.lineIndex);
    const prefix = `(if this is a ${TYPE_NAMES[repair.intended]}) `;
    const hedge = (results: LintResult[]) => results.map(r => ({ ...r, severity: 'warning' as const, message: prefix + r.message }));
    const guess = repair.tier === 'guess';
    const body = guess ? hedge(lintLine(repaired)) : lintLine(repaired);
    const domainList = guess && parsed.type === 'network' ? hedge(domainListFindings(repaired.raw)) : domainListFindings(repaired.raw);
    const reconstructed = [repair.primary, ...remapColumns([...domainList, ...body], repair.edits)];
    return guess ? dedupe([...reconstructed, ...originalReading(parsed, false)]) : reconstructed;
  }

  const results = originalReading(parsed, !repair);
  return repair ? [repair.primary, ...results] : results;
}

export function lintRawLine(raw: string, lineIndex: number, parsed: ParsedLine = parseLine(raw, lineIndex)): LintResult[] {
  if (parsed.type === 'comment' || parsed.type === 'unknown') return [];
  const results = validateInterpretation(parsed);
  const trailingWs = detectTrailingWhitespace(raw);
  if (trailingWs) results.push(trailingWs);
  return results;
}
