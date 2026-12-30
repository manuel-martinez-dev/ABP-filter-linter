import modifierData from '../data/modifiers.json';
import type { LintResult } from '../types';
import { stripNonSpaceWhitespace } from './utils';

const ALIASES = new Map(Object.entries(modifierData.aliases));
export const VALID_MODIFIERS = new Set([...modifierData.valid, ...ALIASES.keys()]);
const DEPRECATED = new Set<string>(modifierData.deprecated);
const MV3_NO_RULE = new Set(modifierData.mv3NoRule);
const VALUE_REQUIRED = new Set(modifierData.valueRequired);
const VALUE_OPTIONAL_ON_EXCEPTION = new Set(modifierData.valueOptionalOnException);
const EXCEPTION_ONLY = new Set(modifierData.exceptionOnly);
const BLOCKING_ONLY = new Set(modifierData.blockingOnly);
const MV3_UNSUPPORTED = new Set(modifierData.mv3Unsupported);
const REWRITE_RESOURCES = new Set(modifierData.rewriteResources);
const FORBIDDEN_ADDHEADER_NAMES = new Set(modifierData.forbiddenAddheaderNames);
const PRIVILEGED_ADDHEADER_NAMES = new Set(modifierData.privilegedAddheaderNames);
const INCOMPATIBLE = modifierData.incompatible as Record<string, string[]>;

// regexes verbatim from ABP core
const INVALID_CSP_RE = /(;|^) ?(base-uri|referrer|report-to|report-uri|upgrade-insecure-requests)\b/i;
const INVALID_HEADER_NAME_RE = /[^!#$%&'*+\-.^_`|~A-Za-z0-9]/;
const INVALID_HEADER_VALUE_RE = /[^\x20-\x7E]/;
export const PATTERN_TOO_SHORT = 'Generic pattern too short';
export const DOUBLED_SEPARATOR = 'Doubled separator "^^"';
export const MISSING_OPTION_SEPARATOR = 'looks like a filter option but has no "$"';
export const MISSING_REGEX_OPTION_SEPARATOR = 'Likely missing "$" between the regex and filter options';
const DOMAIN_ENTRY_RE = /^[\w-]+(\.[\w-]+)*$/;

// ABP ignores "~" on these options (stripped before its option switch), so values are still required/validated
const NEGATION_IGNORED = new Set(['domain', 'rewrite', 'sitekey']);

/** ABP core isValidDomainWildcard: at most one "*", last char only, preceded by "." */
export function hasMalformedWildcard(entry: string): boolean {
  const stars = (entry.match(/\*/g) ?? []).length;
  if (stars === 0) return false;
  if (stars > 1) return true;
  const pos = entry.indexOf('*');
  return pos !== entry.length - 1 || entry.length === 1 || (pos > 0 && entry[pos - 1] !== '.');
}

/** ABP core addheader validation sequence */
function validateAddheaderValue(value: string): string | null {
  const parts = value.split(':');
  if (parts.length < 2) return `"addheader" value must be "[request:|response:]name:value"`;
  let name: string;
  let headerValue: string;
  const maybePhase = parts[0].trim().toLowerCase();
  if (maybePhase === 'request' || maybePhase === 'response') {
    if (parts.length < 3) return `"addheader" with a phase needs "phase:name:value"`;
    name = parts[1].trim().toLowerCase();
    headerValue = parts.slice(2).join(':').trim();
  } else {
    name = parts[0].trim().toLowerCase();
    headerValue = parts.slice(1).join(':').trim();
  }
  if (!name || !headerValue) return `"addheader" header name and value must be non-empty`;
  if (INVALID_HEADER_NAME_RE.test(name)) return `Invalid characters in "addheader" header name "${name}"`;
  if (FORBIDDEN_ADDHEADER_NAMES.has(name)) return `Header "${name}" cannot be modified with "addheader"`;
  if (!name.startsWith('x-') && !PRIVILEGED_ADDHEADER_NAMES.has(name)) {
    return `"addheader" header name must start with "x-" or be "set-cookie"`;
  }
  if (INVALID_HEADER_VALUE_RE.test(headerValue)) return `"addheader" header value must be printable ASCII`;
  return null;
}

function cspColonToken(value: string): string | null {
  for (const directive of value.split(';')) {
    const first = directive.trim().split(/\s+/)[0];
    if (first.includes(':')) return first;
  }
  return null;
}

/** filter_url_not_specific_enough: generic pattern (no domain=/sitekey=) must be ≥4 chars
 *  (minus |/|| prefix) or contain "*" — ABP applies this to @@ exceptions and regex filters too */
function checkPatternSpecificity(pattern: string, bodyOffset: number, results: LintResult[]): void {
  const stripped = pattern.startsWith('||') ? pattern.slice(2)
    : pattern.startsWith('|') ? pattern.slice(1) : pattern;
  if (stripped.length >= 4 || stripped.includes('*')) return;
  results.push({
    message: `${PATTERN_TOO_SHORT} — needs $domain= or $sitekey=, at least 4 characters, or a "*" wildcard`,
    severity: 'error',
    startCol: bodyOffset,
    endCol: bodyOffset + Math.max(pattern.length, 1),
  });
}

// Warn about doubled separators; skip regex filters where "^" is an anchor.
function checkDoubledSeparator(pattern: string, bodyOffset: number, results: LintResult[]): void {
  if (isRegexFilter(pattern)) return;
  const idx = pattern.indexOf('^^');
  if (idx === -1) return;
  results.push({
    message: `${DOUBLED_SEPARATOR} — likely a typo; did you mean "^"?`,
    severity: 'warning',
    startCol: bodyOffset + idx,
    endCol: bodyOffset + idx + 2,
  });
}

// Option-list shape — looser than ABP core ([\w.*-], optional space after commas) so domain-like typos still get flagged
const OPTION_LIST = String.raw`~?[\w.*-]+(?:=[^,]*)?(?:,[ \t]*~?[\w.*-]+(?:=[^,]*)?)*`;
const OPTIONS_RE = new RegExp(String.raw`^(.*)\$(${OPTION_LIST})$`);
const OPTION_TAIL_RE = new RegExp(String.raw`\^(${OPTION_LIST})$`);
const OPTION_LIST_RE = new RegExp(String.raw`^(?:${OPTION_LIST})$`);
const LEADING_OPTION_NAME_RE = /^~?([\w.*-]+)/;

export function isRegexFilter(body: string): boolean {
  return body.length > 1 && body.startsWith('/') && body.endsWith('/');
}

const ABP_FILTER_OPTIONS = /\$(~?[\w-]+(?:=[^,]*)?(?:,~?[\w-]+(?:=[^,]*)?)*)$/;

/** ABP's options "$" if the strict shape matches, else the last loosely matching "$"; -1 for regex filters and literal "$" */
export function findOptionsSeparator(body: string): number {
  const strict = ABP_FILTER_OPTIONS.exec(body);
  if (strict) return strict.index;
  if (isRegexFilter(body)) return -1;
  const match = OPTIONS_RE.exec(body);
  return match ? match[1].length : -1;
}

const SPACED_VALUE_OPTION = /^ *(c *s *p|h *e *a *d *e *r|a *d *d *h *e *a *d *e *r) *=/i;

export function normalizeNetworkBody(body: string): { text: string; rawIndex: number[] } {
  const { text: spaced, rawIndex } = stripNonSpaceWhitespace(body);
  const keep = new Array<boolean>(spaced.length).fill(true);
  const dropSpaces = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (spaced[i] === ' ') keep[i] = false;
  };

  const stripped = spaced.replace(/ +/g, '');
  const options = spaced.includes(' ') && stripped.includes('$') && /\b(csp|header|addheader)=/i.test(stripped)
    ? ABP_FILTER_OPTIONS.exec(stripped) : null;
  if (!options) {
    dropSpaces(0, spaced.length);
  } else {
    let dollar = -1;
    for (let n = stripped.slice(0, options.index).split('$').length; n > 0; n--) dollar = spaced.indexOf('$', dollar + 1);
    dropSpaces(0, dollar);
    let start = dollar + 1;
    for (const option of spaced.slice(dollar + 1).split(',')) {
      const end = start + option.length;
      const valueOption = SPACED_VALUE_OPTION.exec(option);
      if (!valueOption) {
        dropSpaces(start, end);
      } else {
        const valueStart = start + valueOption[0].length;
        dropSpaces(start, valueStart);
        const value = spaced.slice(valueStart, end);
        const first = valueStart + (value.length - value.trimStart().length);
        const last = valueStart + value.trimEnd().length;
        dropSpaces(valueStart, first);
        dropSpaces(last, end);
        for (let i = first + 1; i < last; i++) if (spaced[i] === ' ' && spaced[i - 1] === ' ') keep[i] = false;
      }
      start = end + 1;
    }
  }

  let text = '';
  const kept: number[] = [];
  for (let i = 0; i < spaced.length; i++) {
    if (!keep[i]) continue;
    text += spaced[i];
    kept.push(rawIndex[i]);
  }
  return { text, rawIndex: kept };
}

/** mirrors core: last match-case/~match-case wins */
function hasEffectiveMatchCase(modifierStr: string): boolean {
  let matchCase = false;
  for (const mod of modifierStr.split(',')) {
    const trimmed = mod.trim();
    const negated = trimmed.startsWith('~');
    const raw = negated ? trimmed.slice(1) : trimmed;
    const eqIdx = raw.indexOf('=');
    const key = (eqIdx === -1 ? raw : raw.slice(0, eqIdx)).toLowerCase();
    if (key === 'match-case') matchCase = !negated;
  }
  return matchCase;
}

function unsupportedDnrRegexFeature(source: string): string | null {
  let inClass = false;
  let captures = 0;
  let namedCapture = false;
  const references: string[] = [];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\') {
      const escape = source[++i];
      if (!inClass && /[1-9]/.test(escape ?? '')) {
        const digits = source.slice(i).match(/^\d+/)![0];
        references.push(digits);
        i += digits.length - 1;
      } else if (!inClass && escape === 'k' && source[i + 1] === '<') {
        references.push('named');
      }
      continue;
    }
    if (ch === '[') inClass = true;
    if (ch === ']') inClass = false;
    if (inClass || ch !== '(') continue;
    const tail = source.slice(i + 1);
    if (/^\?(?:[=!]|<[=!])/.test(tail)) return 'lookaround';
    if (tail.startsWith('?<')) {
      namedCapture = true;
      captures++;
    } else if (!tail.startsWith('?')) {
      captures++;
    }
  }
  // Decimal escapes without a matching capture can be legacy octal escapes.
  return references.some(ref => ref === 'named' ? namedCapture : Number(ref) <= captures)
    ? 'backreferences' : null;
}

/** filter_invalid_regexp */
function checkRegexBody(body: string, dollarIdx: number, bodyOffset: number): LintResult | null {
  const pattern = dollarIdx === -1 ? body : body.slice(0, dollarIdx);

  const normalizedBody = body.replace(/\s+/g, '');
  const normDollarIdx = findOptionsSeparator(normalizedBody);
  const normPattern = normDollarIdx === -1 ? normalizedBody : normalizedBody.slice(0, normDollarIdx);
  if (normPattern.length < 2 || !normPattern.startsWith('/') || !normPattern.endsWith('/')) return null;

  const hasMatchCase = normDollarIdx !== -1 && hasEffectiveMatchCase(normalizedBody.slice(normDollarIdx + 1));
  const source = normPattern.slice(1, -1);
  try {
    new RegExp(source, hasMatchCase ? '' : 'i');
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message.replace(/^Invalid regular expression: \/[\s\S]*\/[a-z]*: /, '') : 'invalid';
    return {
      message: `Invalid regular expression: ${msg}`,
      severity: 'error',
      startCol: bodyOffset,
      endCol: bodyOffset + pattern.length,
    };
  }
  const unsupported = unsupportedDnrRegexFeature(source);
  if (unsupported) {
    return {
      message: `Regex ${unsupported} is not supported in Chrome (MV3) — Firefox only`,
      severity: 'warning',
      startCol: bodyOffset,
      endCol: bodyOffset + pattern.length,
    };
  }
  return null;
}

function optionNames(list: string): string[] {
  return list.split(',').map(s => s.trim().replace(/^~/, '').split('=')[0].toLowerCase());
}

/** Dropped "$" after a "/^" regex; ABP reads the line as literal URL text */
function findMissingRegexOptionSeparator(
  body: string,
  isException: boolean,
  bodyOffset: number
): LintResult | null {
  if (!body.startsWith('/^') || isRegexFilter(body)) return null;
  const boundaries: number[] = [];
  for (let slash = body.lastIndexOf('/'); slash > 0; slash = body.lastIndexOf('/', slash - 1)) {
    const tail = body.slice(slash + 1);
    const first = LEADING_OPTION_NAME_RE.exec(tail);
    if (!first || !VALID_MODIFIERS.has(first[1].toLowerCase())) continue;
    if (!OPTION_LIST_RE.test(tail) || !optionNames(tail).every(n => VALID_MODIFIERS.has(n))) continue;
    if (findOptionsSeparator(`${body.slice(0, slash + 1)}$${tail}`) !== slash + 1) continue;
    boundaries.push(slash);
  }
  // ambiguous boundary: skip
  if (boundaries.length !== 1) return null;

  const slash = boundaries[0];
  const pattern = body.slice(0, slash + 1);
  const tail = body.slice(slash + 1);
  const source = pattern.replace(/\s+/g, '').slice(1, -1);
  let compiles = true;
  try {
    new RegExp(source, hasEffectiveMatchCase(tail.replace(/\s+/g, '')) ? '' : 'i');
  } catch {
    compiles = false;
  }
  const confident = compiles && new Set(optionNames(tail)).size >= 2;
  const prefix = isException ? '@@' : '';
  return {
    message: `${MISSING_REGEX_OPTION_SEPARATOR} — did you mean "${prefix}${pattern}$${tail}"? `
      + 'As written, ABP reads the whole line, options included, as literal URL text.',
    severity: confident ? 'error' : 'warning',
    startCol: bodyOffset + slash,
    endCol: bodyOffset + slash + 1 + tail.split(',')[0].trimEnd().length,
  };
}

/** A dropped "$" leaves a valid filter whose option names are matched as literal URL text */
function checkMissingOptionSeparator(
  body: string,
  isException: boolean,
  bodyOffset: number,
  results: LintResult[]
): void {
  if (isRegexFilter(body)) return;
  const m = OPTION_TAIL_RE.exec(body);
  if (!m) return;
  if (!optionNames(m[1]).every(n => VALID_MODIFIERS.has(n))) return;
  const caretIdx = body.length - m[0].length;
  // parser strips "@@", so put it back or the suggestion turns an exception into a blocking rule
  const prefix = isException ? '@@' : '';
  const options = m[1].replace(/,[ \t]+/g, ',');
  results.push({
    message: `"${m[1]}" ${MISSING_OPTION_SEPARATOR} — did you mean `
      + `"${prefix}${body.slice(0, caretIdx + 1)}$${options}"? `
      + `As written, "${m[1]}" is matched as literal URL text.`,
    severity: 'error',
    startCol: bodyOffset + caretIdx,
    endCol: bodyOffset + body.length,
  });
}

export function validateNetworkRule(
  body: string,
  isException: boolean,
  bodyOffset: number
): LintResult[] {
  const results: LintResult[] = [];

  const dollarIdx = findOptionsSeparator(body);
  if (dollarIdx === -1) {
    const missingRegexSep = findMissingRegexOptionSeparator(body, isException, bodyOffset);
    if (missingRegexSep) return [missingRegexSep];
  }
  checkDoubledSeparator(dollarIdx === -1 ? body : body.slice(0, dollarIdx), bodyOffset, results);
  const regexBodyResult = checkRegexBody(body, dollarIdx, bodyOffset);
  if (regexBodyResult) results.push(regexBodyResult);

  if (dollarIdx === -1) {
    checkPatternSpecificity(body, bodyOffset, results);
    checkMissingOptionSeparator(body, isException, bodyOffset, results);
    return results;
  }

  const modifierStr = body.slice(dollarIdx + 1);
  const modifiers = modifierStr.split(',');
  const modifierNames: string[] = [];
  const positiveModifierNames = new Set<string>();
  let modRunningOffset = 0;

  // ~domain= counts too — ABP strips "~" before its option switch
  let hasDomainValue = false;
  let hasSitekeyValue = false;
  let hasNegatedThirdParty = false;
  let hasRewrite = false;

  /** Tokens that are unknown but look like domain names — checked after the loop */
  const domainLikeUnknowns: Array<{ key: string; start: number; end: number }> = []; // key used for fallback "Unknown modifier" message

  const seenPolarities = new Map<string, Set<boolean>>();
  const mv3Warned = new Set<string>();
  const hasAddheader = modifiers.some(m => /^addheader(=|$)/i.test(m.trim()));

  for (const mod of modifiers) {
    const trimmedMod = mod.trim();
    const negated = trimmedMod.startsWith('~');
    const raw = negated ? trimmedMod.slice(1) : trimmedMod;
    // split at first "=" only — values may contain "=" (e.g. header=X-Frame-Options=deny)
    const eqIdx = raw.indexOf('=');
    // ABP matches option names case-insensitively
    let key = (eqIdx === -1 ? raw : raw.slice(0, eqIdx)).toLowerCase();
    const value = eqIdx === -1 ? undefined : raw.slice(eqIdx + 1);
    const leading = mod.length - mod.trimStart().length;
    const modStart = bodyOffset + dollarIdx + 1 + modRunningOffset + leading;
    const modEnd = modStart + trimmedMod.length;
    modRunningOffset += mod.length + 1; // +1 for the comma

    if (!VALID_MODIFIERS.has(key)) {
      if (/^~?[\w-]+(\.[\w-]+)+$/.test(trimmedMod)) {
        domainLikeUnknowns.push({ key: trimmedMod, start: modStart, end: modEnd });
      } else {
        results.push({
          message: `Unknown modifier "${key}"`,
          severity: 'error',
          startCol: modStart,
          endCol: modEnd,
        });
      }
      continue;
    }

    const canonical = ALIASES.get(key);
    if (canonical) {
      results.push({
        message: `"${key}" is a legacy alias of "${canonical}" — use "${canonical}"`,
        severity: 'warning',
        startCol: modStart + (negated ? 1 : 0),
        endCol: modStart + (negated ? 1 : 0) + key.length,
      });
      key = canonical;
    }

    if (DEPRECATED.has(key)) {
      results.push({
        message: `"${key}" is deprecated and may not be supported in future ABP versions`,
        severity: 'warning',
        startCol: modStart,
        endCol: modEnd,
      });
    }

    // either order breaks the content-type bitmask
    const dupPolarity = NEGATION_IGNORED.has(key) || key === 'third-party' ? false : negated;
    const seen = seenPolarities.get(key);
    if (seen) {
      if (seen.has(dupPolarity)) {
        results.push({
          message: `Duplicate modifier "${key}"`,
          severity: 'warning',
          startCol: modStart,
          endCol: modEnd,
        });
      } else {
        seen.add(dupPolarity);
        if (key !== 'match-case') {
          results.push({
            message: `"${key}" is combined with its own negation "~${key}"`,
            severity: 'error',
            startCol: modStart,
            endCol: modEnd,
          });
        }
      }
    } else {
      seenPolarities.set(key, new Set([dupPolarity]));
    }

    // exception-only modifiers on non-@@ rules
    if (!negated && EXCEPTION_ONLY.has(key) && !isException && !(key === 'document' && hasAddheader)) {
      results.push({
        message: `"${key}" has no effect on a blocking rule — use it on an exception rule (@@)`,
        severity: 'error',
        startCol: modStart,
        endCol: modEnd,
      });
    }

    // blocking-only modifiers on @@ rules
    if (isException && BLOCKING_ONLY.has(key)) {
      results.push({
        message: `"${key}" is only valid on blocking rules`,
        severity: 'error',
        startCol: modStart,
        endCol: modEnd,
      });
    }

    if (MV3_UNSUPPORTED.has(key) && !mv3Warned.has(key)) {
      mv3Warned.add(key);
      results.push({
        message: `"${key}" has no effect in Chrome (MV3) — Firefox only`,
        severity: 'warning',
        startCol: modStart,
        endCol: modEnd,
      });
    }

    if (MV3_NO_RULE.has(key) && !negated && !mv3Warned.has(key)) {
      mv3Warned.add(key);
      results.push({
        message: `"${key}" makes no rule in Chrome (MV3)`,
        severity: 'warning',
        startCol: modStart,
        endCol: modEnd,
      });
    }

    if (key === 'domain' && value) hasDomainValue = true;
    if (key === 'sitekey' && value) hasSitekeyValue = true;
    if (negated && key === 'third-party') hasNegatedThirdParty = true;

    // value required but missing
    if ((!negated || NEGATION_IGNORED.has(key)) && VALUE_REQUIRED.has(key)) {
      if (!value || value.trim() === '') {
        // blocking-only modifiers on @@ are already rejected outright — don't stack a second error
        if (!(isException && (VALUE_OPTIONAL_ON_EXCEPTION.has(key) || BLOCKING_ONLY.has(key)))) {
          results.push({
            message: `Modifier "${key}" requires a value (e.g. ${key}=...)`,
            severity: 'error',
            startCol: modStart,
            endCol: modEnd,
          });
        }
      } else if (key === 'rewrite') {
        if (!value.startsWith(modifierData.rewritePrefix)) {
          results.push({
            message: `"rewrite" value must start with "${modifierData.rewritePrefix}"`,
            severity: 'error',
            startCol: modStart,
            endCol: modEnd,
          });
        } else {
          hasRewrite = true;
          const resource = value.slice(modifierData.rewritePrefix.length);
          if (!REWRITE_RESOURCES.has(resource)) {
            results.push({
              message: `Unknown rewrite resource "${resource}"`,
              severity: 'error',
              startCol: modStart,
              endCol: modEnd,
            });
          }
        }
      } else if (key === 'domain') {
        const valueStart = modEnd - value.length;
        let entryOffset = 0;
        let emptyReported = false;
        for (const entry of value.split('|')) {
          const entryStart = valueStart + entryOffset;
          entryOffset += entry.length + 1; // +1 for the "|"
          const bare = entry.startsWith('~') ? entry.slice(1) : entry;
          if (bare === '') {
            if (!emptyReported) {
              results.push({
                message: `"domain=" contains an empty entry — check for consecutive, leading, or trailing "|"`,
                severity: 'error',
                startCol: modStart,
                endCol: modEnd,
              });
              emptyReported = true;
            }
            continue;
          }
          const bareStart = entryStart + (entry.length - bare.length);
          const bareEnd = bareStart + bare.length;
          if (bare.includes('?')) {
            results.push({
              message: `"domain=" entry "${bare}" must not contain "?"`,
              severity: 'error',
              startCol: bareStart,
              endCol: bareEnd,
            });
          } else if (hasMalformedWildcard(bare)) {
            results.push({
              message: `Invalid wildcard in "domain=" entry "${bare}" — only a single trailing ".*" is allowed`,
              severity: 'error',
              startCol: bareStart,
              endCol: bareEnd,
            });
          } else if (bare.endsWith('.*')) {
            results.push({
              message: `Wildcard TLD in "domain=" drops the whole filter in Chrome (MV3) — Firefox-only syntax`,
              severity: 'error',
              startCol: bareStart,
              endCol: bareEnd,
            });
          } else if (/[^\x00-\x7F]/.test(bare)) {
            results.push({
              message: `"domain=" entries must be ASCII (use punycode)`,
              severity: 'error',
              startCol: bareStart,
              endCol: bareEnd,
            });
          } else if (!DOMAIN_ENTRY_RE.test(bare)) {
            results.push({
              message: `"domain=" entry "${bare}" is not a valid domain`,
              severity: 'error',
              startCol: bareStart,
              endCol: bareEnd,
            });
          }
        }
      } else if (key === 'addheader' && !isException) {
        const message = validateAddheaderValue(value);
        if (message) {
          results.push({ message, severity: 'error', startCol: modStart, endCol: modEnd });
        }
      } else if (key === 'csp' && !isException) {
        const forbidden = INVALID_CSP_RE.exec(value);
        if (forbidden) {
          results.push({
            message: `CSP directive "${forbidden[2]}" is not allowed in "csp="`,
            severity: 'error',
            startCol: modStart,
            endCol: modEnd,
          });
        }
      } else if (key === 'header') {
        const headerEq = value.indexOf('=');
        if (headerEq === 0) {
          results.push({
            message: `"header" name must not be empty`,
            severity: 'error',
            startCol: modStart,
            endCol: modEnd,
          });
        } else if (headerEq > 0 && headerEq < value.length - 1 && /^\/[\s\S]*\/$/.test(value.slice(headerEq + 1))) {
          results.push({
            message: `Regex header values are reserved and not supported`,
            severity: 'error',
            startCol: modStart,
            endCol: modEnd,
          });
        }
      }
    }

    const cspToken = key === 'csp' && !negated && value ? cspColonToken(value) : null;
    if (cspToken) {
      results.push({
        message: `CSP needs a space between directive and value ("script-src 'none'") — the browser ignores "${cspToken}"`,
        severity: 'warning',
        startCol: modStart,
        endCol: modEnd,
      });
    }

    modifierNames.push(key);
    if (!negated) positiveModifierNames.add(key);
  }

  if (!hasDomainValue && !hasSitekeyValue) {
    checkPatternSpecificity(body.slice(0, dollarIdx), bodyOffset, results);
  }

  if (hasRewrite && !isException) {
    const pattern = body.slice(0, dollarIdx);
    const anchored = pattern.startsWith('||')
      ? hasDomainValue || hasNegatedThirdParty
      : pattern.startsWith('*') && hasDomainValue;
    if (!anchored) {
      results.push({
        message: `"rewrite" requires a pattern starting with "||" (plus domain= or ~third-party) or "*" (plus domain=)`,
        severity: 'error',
        startCol: bodyOffset + dollarIdx,
        endCol: bodyOffset + body.length,
      });
    }
  }

  // domain= comma-separator check
  if (domainLikeUnknowns.length > 0) {
    if (modifierNames.includes('domain')) {
      for (const { start, end } of domainLikeUnknowns) {
        results.push({
          message: `Use "|" to separate multiple domains in "domain=" (e.g. domain=foo.com|bar.com)`,
          severity: 'warning',
          startCol: start,
          endCol: end,
        });
      }
    } else {
      for (const { key, start, end } of domainLikeUnknowns) {
        results.push({
          message: `Unknown modifier "${key}"`,
          severity: 'error',
          startCol: start,
          endCol: end,
        });
      }
    }
  }

  // Incompatibility checks
  for (const [mod, incompatibles] of Object.entries(INCOMPATIBLE)) {
    if (!positiveModifierNames.has(mod)) continue;
    if (mod === 'document' && (isException || hasAddheader)) continue;
    for (const inc of incompatibles) {
      if (positiveModifierNames.has(inc)) {
        results.push({
          message: `"${mod}" cannot be combined with "${inc}"`,
          severity: 'error',
          startCol: bodyOffset + dollarIdx,
          endCol: bodyOffset + body.length,
        });
      }
    }
  }

  return results;
}
