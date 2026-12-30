import type { LintResult } from '../types';

/** ABP restrictedByDomain (core /,[^~][^,.]*\.[^,]/ on the raw list): at least one
 *  non-negated entry with a dot that has a char before and after it, or exactly "localhost"
 *  (case-sensitive — core tests the raw text, lowercasing happens later) */
export function isRestrictedByDomain(domains: string[]): boolean {
  return domains.some(d => !d.startsWith('~') &&
    (/^.[^.]*\../.test(d) || d === 'localhost'));
}

export const DOMAIN_PATTERN = String.raw`~?[a-zA-Z0-9*-]+(?:\.[a-zA-Z0-9*-]+)+`;
const DOMAIN_RE = new RegExp(`^${DOMAIN_PATTERN}$`);

export function isDomainLike(entry: string): boolean {
  return DOMAIN_RE.test(entry);
}

export function abbreviateDomains(list: string[]): string {
  if (list.length <= 3) return list.join(',');
  return `${list[0]},…,${list[list.length - 1]} (${list.length} domains)`;
}

export function domainScope(domains: string[]): 'global' | 'exclusion-only' | 'scoped' {
  if (domains.length === 0) return 'global';
  return domains.every(d => d.startsWith('~')) ? 'exclusion-only' : 'scoped';
}

export function stripNonSpaceWhitespace(body: string): { text: string; rawIndex: number[] } {
  const rawIndex: number[] = [];
  let text = '';
  for (let i = 0; i < body.length; i++) {
    if (/[^\S ]/.test(body[i])) continue;
    rawIndex.push(i);
    text += body[i];
  }
  return { text, rawIndex };
}

export function mapToRaw(results: LintResult[], rawIndex: number[], bodyOffset: number, rawLength: number): LintResult[] {
  const at = (i: number) => (i < rawIndex.length ? rawIndex[i] : rawLength);
  return results.map(r => ({
    ...r,
    startCol: bodyOffset + at(r.startCol),
    endCol: bodyOffset + (r.endCol > r.startCol ? at(r.endCol - 1) + 1 : at(r.startCol)),
  }));
}

export function quotedEnd(selector: string, start: number): number {
  let i = start + 1;
  while (i < selector.length && selector[i] !== selector[start]) i += selector[i] === '\\' ? 2 : 1;
  return Math.min(i + 1, selector.length);
}

export function stripCssComments(selector: string): string {
  let out = '';
  for (let i = 0; i < selector.length;) {
    if (selector[i] === '"' || selector[i] === "'") {
      const end = quotedEnd(selector, i);
      out += selector.slice(i, end);
      i = end;
    } else if (selector.startsWith('/*', i)) {
      const end = selector.indexOf('*/', i + 2);
      i = end === -1 ? selector.length : end + 2;
    } else {
      out += selector[i++];
    }
  }
  return out;
}

export function maskQuoted(selector: string): string {
  let masked = '';
  for (let i = 0; i < selector.length;) {
    if (selector[i] === '"' || selector[i] === "'") {
      const end = quotedEnd(selector, i);
      masked += selector[i] + 'x'.repeat(Math.max(end - i - 2, 0)) + (end - i > 1 ? selector[end - 1] : '');
      i = end;
    } else {
      masked += selector[i++];
    }
  }
  return masked;
}
