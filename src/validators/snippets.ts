import { RegExpParser, visitRegExpAST } from '@eslint-community/regexpp';
import { isTraversal, parse as parseCss } from 'css-what';
import type { Selector } from 'css-what';
import snippetData from '../data/snippets.json';
import type { LintResult } from '../types';
import { maskQuoted, stripCssComments } from './utils';

interface ArgSchema {
  name: string;
  required: boolean;
  variadic?: boolean;
  max?: number;
  enum?: string[];
  enumCaseInsensitive?: boolean;
  keywords?: string[];
  pairs?: boolean;
  numeric?: boolean;
  pattern?: string;
  regex?: boolean | 'comma-separated' | 'space-separated' | 'unflagged' | 'needle-tokens';
  regexPrefix?: string;
  warnUnless?: string[];
  selector?: boolean | 'search';
  nonEmpty?: boolean;
  when?: { arg: number; equals: string; required?: boolean };
}

interface SnippetSchema {
  since: string;
  args: ArgSchema[];
  category?: string;
  noRace?: boolean;
  race?: boolean;
}

const SNIPPETS = new Map(Object.entries(snippetData.snippets as Record<string, SnippetSchema>));
const DEPRECATED = new Map(Object.entries(snippetData.deprecated as Record<string, string>));

/** Hyphenated names only — short ones (log, race, …) collide with legit text args */
const NESTABLE_NAMES = [...SNIPPETS.keys(), ...DEPRECATED.keys()].filter(n => n.includes('-'));

/** Snippet name at the start of an arg value = likely a call pasted inside quotes */
function findNestedSnippetName(argVal: string): string | null {
  const trimmed = argVal.trimStart();
  for (const name of NESTABLE_NAMES) {
    if (trimmed === name) return name;
    if (trimmed.startsWith(name) && /[ \t]/.test(trimmed[name.length])) return name;
  }
  return null;
}

export function isPassiveSnippet(name: string): boolean {
  return name.startsWith('log-if-') || name === 'race';
}

export function snippetChainRequiresDomain(calls: SnippetCall[]): boolean {
  return !(calls.length > 0 && calls.every(call => isPassiveSnippet(call.name)));
}

/** Snippets where specific arg positions forbid certain shadow DOM demarcators */
const FORBIDDEN_DEMARCATORS: Record<string, Array<{ argIndex: number; tokens: string[] }>> = {
  'hide-if-contains-visible-text': [
    { argIndex: 1, tokens: ['^^svg^^'] }, // selector
    { argIndex: 2, tokens: ['^^svg^^'] }, // searchSelector
  ],
  'hide-if-has-and-matches-style': [
    { argIndex: 0, tokens: ['^^sh^^', '^^svg^^'] }, // search
  ],
};

/** Levenshtein distance for typo suggestions */
function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

export const SNIPPET_NAMES: readonly string[] = [...SNIPPETS.keys()];
export const SNIPPET_NAME_SET: ReadonlySet<string> = new Set(SNIPPET_NAMES);

function findClosest(name: string): string | null {
  const closest = closestSnippet(name);
  return closest && closest.distance <= 3 ? closest.name : null;
}

export function closestSnippet(name: string): { name: string; distance: number } | null {
  let best: { name: string; distance: number } | null = null;
  for (const candidate of SNIPPET_NAMES) {
    const distance = levenshtein(name, candidate);
    if (!best || distance < best.distance) best = { name: candidate, distance };
  }
  return best;
}

interface ParsedArgDetail {
  value: string;
  rawStart: number;
  start: number;
  end: number;
  rawEnd: number;
}

const FULLY_QUOTED = /^'(?:[^'\\]|\\[\s\S])*'$/;

function closingRegexSlash(body: string, open: number): number {
  for (let j = open + 1; j < body.length; j++) {
    if (body[j] === '\\') { j++; continue; }
    if (body[j] === "'") return -1;
    if (body[j] === '/') return j;
  }
  return -1;
}

function parseSnippetArgsDetailed(body: string): ParsedArgDetail[] {
  const result: ParsedArgDetail[] = [];
  let i = 0;
  while (i < body.length) {
    if (body[i] === ' ' || body[i] === '\t') { i++; continue; }
    const rawStart = i;
    let value = '';
    const close = body[i] === '/' ? closingRegexSlash(body, i) : -1;
    if (close !== -1) {
      value += body.slice(i, close + 1);
      i = close + 1;
    }
    let inQuote = false;
    while (i < body.length) {
      const ch = body[i];
      if (ch === '\\' && i + 1 < body.length) { value += body[i + 1]; i += 2; continue; }
      if (ch === "'") { inQuote = !inQuote; i++; continue; }
      if (!inQuote && (ch === ' ' || ch === '\t')) break;
      value += ch;
      i++;
    }
    const quoted = FULLY_QUOTED.test(body.slice(rawStart, i));
    result.push({ value, rawStart, start: quoted ? rawStart + 1 : rawStart, end: quoted ? i - 1 : i, rawEnd: i });
  }
  return result;
}

export interface SnippetCall {
  name: string;
  args: string[];
  runtimeArgs?: Array<string | null>;
  /** source-accurate column ranges for each arg, relative to the snippet body start */
  argOffsets?: Array<{ start: number; end: number }>;
  /** char offset of the snippet name within the body */
  nameOffset: number;
  nameLength?: number;
  ambiguous?: boolean;
}

function unquotedRegexBreak(raw: string): boolean {
  const close = closingRegexSlash(raw, 0);
  for (let i = 1; i < close; i++) {
    if (raw[i] === '\\') { i++; continue; }
    if (raw[i] === ' ' || raw[i] === '\t') return true;
  }
  return false;
}

const isBoundary = (ch: string | undefined) =>
  ch === undefined || ch === ' ' || ch === '\t' || ch === ';';

interface BodyScanHandlers {
  escape?: (i: number) => void;
  quoteOpen?: (i: number) => void;
  quoteClose?: (i: number) => void;
  separator?: (i: number) => void;
  char?: (i: number) => void;
}

/** Shared escape/quote walker; parseSnippetArgsDetailed stays separate (value-position regex entry, merges adjacent runs) */
function scanBody(body: string, on: BodyScanHandlers): { inQuote: boolean; quoteStart: number } {
  let inQuote = false;
  let quoteStart = -1;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\' && i + 1 < body.length) { on.escape?.(i); i++; continue; }
    if (ch === "'") {
      if (!inQuote) { inQuote = true; quoteStart = i; on.quoteOpen?.(i); }
      else { inQuote = false; quoteStart = -1; on.quoteClose?.(i); }
      continue;
    }
    if (ch === ';' && !inQuote) { on.separator?.(i); continue; }
    on.char?.(i);
  }

  return { inQuote, quoteStart };
}

export function endsWithDanglingEscape(body: string): boolean {
  const text = body.trimEnd();
  let slashes = 0;
  for (let k = text.length - 1; k >= 0 && text[k] === '\\'; k--) slashes++;
  return slashes % 2 === 1;
}

export function danglingEscapeFinding(body: string, bodyOffset: number): LintResult | null {
  if (!endsWithDanglingEscape(body)) return null;
  let lastSeparator = -1;
  scanBody(body, { separator: i => { lastSeparator = i; } });
  const tail = body.slice(lastSeparator + 1);
  return {
    message: 'The filter ends with a backslash, which escapes the end of the filter — ABP drops this command',
    severity: 'error',
    startCol: bodyOffset + lastSeparator + 1 + (tail.length - tail.trimStart().length),
    endCol: bodyOffset + body.trimEnd().length,
  };
}

function trimCommand(part: string): string {
  let end = part.length;
  while (end > 0 && /\s/.test(part[end - 1])) {
    let slashes = 0;
    for (let k = end - 2; k >= 0 && part[k] === '\\'; k--) slashes++;
    if (slashes % 2 === 1) break;
    end--;
  }
  return part.slice(0, end).trimStart();
}

/** Split a snippet filter body (after #$#) by `;` respecting single-quoted strings */
export function splitSnippetChain(body: string): SnippetCall[] {
  const parts: string[] = [];
  let current = '';
  scanBody(body, {
    escape: i => { current += body[i] + body[i + 1]; },
    quoteOpen: i => { current += body[i]; },
    quoteClose: i => { current += body[i]; },
    separator: () => { parts.push(current); current = ''; },
    char: i => { current += body[i]; },
  });
  if (current.length > 0) parts.push(current);
  if (endsWithDanglingEscape(body)) parts.pop();

  const calls: SnippetCall[] = [];
  let offset = 0;

  for (const part of parts) {
    const trimmed = trimCommand(part);
    if (trimmed.length === 0) { offset += part.length + 1; continue; }

    const base = body.indexOf(trimmed, offset);
    const [nameToken, ...argTokens] = parseSnippetArgsDetailed(trimmed);
    const name = decodeSnippetArgument(trimmed.slice(nameToken.start, nameToken.end)) ?? nameToken.value;
    const ambiguous = argTokens.some(a =>
      trimmed[a.start] === '/' && trimmed[a.start - 1] !== "'" && unquotedRegexBreak(trimmed.slice(a.start, a.end)));
    calls.push({
      name,
      nameLength: nameToken.rawEnd - nameToken.rawStart,
      args: argTokens.map(a => a.value),
      runtimeArgs: argTokens.map(a => decodeSnippetArgument(trimmed.slice(a.start, a.end))),
      argOffsets: argTokens.map(a => ({ start: base + a.start, end: base + a.end })),
      nameOffset: base + nameToken.rawStart,
      ambiguous,
    });
    offset += part.length + 1;
  }

  return calls;
}

function decodeSnippetArgument(raw: string, offsets?: Array<{ start: number; end: number }>): string | null {
  let value = '';
  for (let i = 0; i < raw.length;) {
    const start = i;
    let character = raw[i++];
    if (character === "'") continue;
    if (character === '\\') {
      if (i === raw.length) return null;
      character = raw[i++];
      if (character === 'u') {
        const hex = raw.slice(i, i + 4);
        // Malformed Unicode escapes can consume argument boundaries in ABP's parser.
        if (!/^[\da-fA-F]{4}$/.test(hex)) return null;
        character = String.fromCharCode(parseInt(hex, 16));
        i += 4;
      } else {
        character = ({ n: '\n', r: '\r', t: '\t' } as Record<string, string>)[character] ?? character;
      }
    }
    value += character;
    offsets?.push({ start, end: i });
  }
  return value;
}

function argumentSchema(schema: SnippetSchema, index: number): ArgSchema | undefined {
  const last = schema.args[schema.args.length - 1];
  return schema.args[index] ?? (last?.variadic ? last : undefined);
}

function activeArgument(arg: ArgSchema, args: Array<string | null>): boolean {
  return !arg.when || args[arg.when.arg] === arg.when.equals;
}

function regexParts(pattern: string): { source: string; flags: string } | null {
  const end = pattern[0] === '/' ? pattern.lastIndexOf('/') : 0;
  return end > 0 ? { source: pattern.slice(1, end), flags: pattern.slice(end + 1) } : null;
}

interface NeedleToken {
  token: string;
  pattern: string;
  url: boolean;
  rawStart: number;
  start: number;
}

function needleTokens(value: string): NeedleToken[] {
  return [...value.matchAll(/\S+/g)].map(match => {
    const url = match[0].startsWith('url:');
    const rawStart = match.index ?? 0;
    return { token: match[0], pattern: url ? match[0].slice(4) : match[0], url, rawStart, start: rawStart + (url ? 4 : 0) };
  });
}

function regexPatterns(value: string, arg: ArgSchema): string[] {
  if (arg.regexPrefix && value.startsWith(arg.regexPrefix)) value = value.slice(arg.regexPrefix.length);
  const mode = arg.regex;
  return mode === 'comma-separated' ? value.split(',').map(s => s.trim())
    : mode === 'space-separated' ? value.split(/ +/)
    : mode === 'needle-tokens' ? needleTokens(value).map(t => t.pattern) : [value];
}

function isMalformedPattern(pattern: string, arg: ArgSchema): boolean {
  if (arg.regex === 'unflagged' && !pattern.endsWith('/')) return false;
  const parts = regexParts(pattern);
  if (!parts) return false;
  try {
    new RegExp(parts.source, parts.flags);
    return false;
  } catch {
    return true;
  }
}

function hasMalformedRegex(value: string, arg: ArgSchema): boolean {
  return regexPatterns(value, arg).some(pattern => isMalformedPattern(pattern, arg));
}

function cutNeedleRegex(tokens: NeedleToken[], value: string): string | null {
  let close = -1;
  for (let i = 0; i < tokens.length - 1; i++) {
    const first = tokens[i].pattern;
    if (!first.startsWith('/') || first.indexOf('/', 1) !== -1) continue;
    if (close <= i) {
      close = i + 1;
      while (close < tokens.length && !tokens[close].url && !/\/[dgimsuyv]*$/.test(tokens[close].token)) close++;
    }
    if (close === tokens.length || tokens[close].url) continue;
    const parts = regexParts([first, ...tokens.slice(i + 1, close + 1).map(t => t.token)].join(' '));
    if (!parts) continue;
    try {
      new RegExp(parts.source, parts.flags);
      return value.slice(tokens[i].rawStart, tokens[close].rawStart + tokens[close].token.length);
    } catch {
      continue;
    }
  }
  return null;
}

function needleWarnings(value: string, range: { startCol: number; endCol: number }): LintResult[] {
  const tokens = needleTokens(value);
  const results: LintResult[] = [];
  if (tokens.some(t => t.token === 'url:')) {
    results.push({ message: 'Empty "url:" token in the needle — the snippet ignores it', severity: 'warning', ...range });
  }
  const cut = cutNeedleRegex(tokens, value);
  if (cut) {
    results.push({
      message: `The needle is split on spaces and every token must match: "${value}" cuts the regex "${cut}"`,
      severity: 'warning',
      ...range,
    });
  }
  return results;
}

const isMouseEventOption = (option: string) =>
  option === 'trigger' || option === 'continue' || option.startsWith('event') || option.startsWith('delay');

function mouseEventArgFindings(value: string): Array<{ message: string; severity: 'error' | 'warning' }> {
  const parts = value.split('$');
  if (parts.length < 2) return [];
  const findings: Array<{ message: string; severity: 'error' | 'warning' }> = [];
  if (!parts[0].trim()) {
    findings.push({ message: 'The selector before "$" is empty — the snippet throws and the filter does nothing', severity: 'error' });
  }
  if (!parts[1].toLowerCase().split(',').filter(Boolean).every(isMouseEventOption)) {
    findings.push({
      message: `simulate-mouse-event cuts each argument at the first "$": the selector is "${parts[0]}" and "${parts[1]}" is read as options`,
      severity: 'warning',
    });
  }
  if (parts.length > 2) {
    findings.push({
      message: `simulate-mouse-event reads options only up to the second "$": "$${parts.slice(2).join('$')}" is ignored`,
      severity: 'warning',
    });
  }
  return findings;
}

const regexChecks = new WeakMap<SnippetCall, { key: string; invalid: Set<number> }>();

function malformedRegexArguments(call: SnippetCall): Set<number> {
  const args = call.runtimeArgs ?? call.args;
  const key = JSON.stringify([call.name, args]);
  const cached = regexChecks.get(call);
  if (cached?.key === key) return cached.invalid;
  const invalid = new Set<number>();
  const schema = SNIPPETS.get(call.name);
  if (schema) args.forEach((value, index) => {
    const arg = argumentSchema(schema, index);
    if (value !== null && arg?.regex && activeArgument(arg, args) && hasMalformedRegex(value, arg)) invalid.add(index);
  });
  regexChecks.set(call, { key, invalid });
  return invalid;
}

function argumentRanges(call: SnippetCall, bodyOffset: number): Array<{ startCol: number; endCol: number }> {
  let start = bodyOffset + call.nameOffset + call.name.length + 1;
  return call.args.map((raw, index) => {
    const offset = call.argOffsets?.[index];
    const quotes = offset && raw.trim() === '' ? 1 : 0;
    const range = offset
      ? { startCol: bodyOffset + offset.start - quotes, endCol: bodyOffset + offset.end + quotes }
      : { startCol: start, endCol: start + raw.length };
    start += raw.length + 1;
    return range;
  });
}

function hasDecodingFailure(call: SnippetCall): boolean {
  return call.runtimeArgs?.includes(null) === true;
}

function enumIncludes(arg: ArgSchema, value: string): boolean {
  if (!arg.enum) return true;
  if (!arg.enumCaseInsensitive) return arg.enum.includes(value);
  const lower = value.toLowerCase();
  return arg.enum.some(v => v.toLowerCase() === lower);
}

function keywordTypo(value: string, keywords: readonly string[]): string | null {
  if (value.length < 4 || keywords.includes(value) || /^\d+$/.test(value)) return null;
  const lower = value.toLowerCase();
  const caseSlip = keywords.find(k => k.toLowerCase() === lower);
  if (caseSlip) return caseSlip;
  const suffixed = keywords.find(k => lower.startsWith(k.toLowerCase()) && value.length - k.length <= 3);
  if (suffixed) return suffixed;
  if (value.length < 5) return null;
  return keywords.find(k => Math.abs(value.length - k.length) <= 1 && levenshtein(value, k) === 1) ?? null;
}

const RACE_END_ACTIONS = new Set(['stop', 'end', 'finish']);

function isRaceEnd(action: string | null | undefined): boolean {
  return action != null && RACE_END_ACTIONS.has(action);
}

const FORGIVING_OPEN = /:(?:is|where)\(/iy;

function stripForgivingLists(selector: string): string {
  let out = '';
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < selector.length && selector[j] !== ch) j += selector[j] === '\\' ? 2 : 1;
      out += selector.slice(i, j + 1);
      i = j;
      continue;
    }
    FORGIVING_OPEN.lastIndex = i;
    if (!FORGIVING_OPEN.test(selector)) {
      out += ch;
      continue;
    }
    let depth = 1;
    let quote = '';
    let j = FORGIVING_OPEN.lastIndex;
    for (; j < selector.length && depth > 0; j++) {
      const c = selector[j];
      if (quote) {
        if (c === '\\') j++;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    }
    out += ':is(*)';
    i = j - 1;
  }
  return out;
}

function hasNonCssAttributeAction(selectors: Selector[][]): boolean {
  return selectors.some(sequence => sequence.some(token =>
    (token.type === 'attribute' && token.action === 'not') ||
    (token.type === 'pseudo' && Array.isArray(token.data) && hasNonCssAttributeAction(token.data))));
}

function invalidPreventListenerSelector(selector: string): { reason: string; certain: boolean } | null {
  if (selector === 'window' || selector === 'document') return null;
  const css = stripForgivingLists(stripCssComments(selector));
  if (!css.trim()) return { reason: 'empty selector', certain: true };
  if (/\^\^(?:sh|svg)\^\^/.test(maskQuoted(css))) return { reason: 'demarcators are not CSS', certain: true };
  let parsed: Selector[][];
  try {
    parsed = parseCss(css);
  } catch (e: unknown) {
    return { reason: e instanceof Error ? e.message : 'invalid selector', certain: false };
  }
  if (parsed.some(sequence => sequence.length === 0 || isTraversal(sequence[0]))) {
    return { reason: 'starts with a combinator', certain: true };
  }
  if (parsed.some(sequence => isTraversal(sequence[sequence.length - 1]))) {
    return { reason: 'ends with a combinator', certain: true };
  }
  return hasNonCssAttributeAction(parsed) ? { reason: '"!=" is not CSS', certain: true } : null;
}

// Nested snippet call pasted into an argument (checks every arg, not just schema slots).
// Debugging snippets take free text / log-filter patterns, so their args are exempt.
function nestedCallFindings(
  schema: SnippetSchema,
  args: Array<string | null>,
  ranges: Array<{ startCol: number; endCol: number }>
): LintResult[] {
  const results: LintResult[] = [];
  if (schema.category === 'debugging') return results;
  for (let i = 0; i < args.length; i++) {
    const argVal = args[i];
    const nested = argVal === null || argVal === undefined ? null : findNestedSnippetName(argVal);
    if (nested) {
      results.push({
        message: `Argument looks like a nested "${nested}" snippet call — check quoting`,
        severity: 'warning',
        ...ranges[i],
      });
    }
  }
  return results;
}

export function validateSnippetCall(
  call: SnippetCall,
  bodyOffset: number,
  exception = false
): LintResult[] {
  const results: LintResult[] = [];
  const { name, nameOffset } = call;
  const args = call.runtimeArgs ?? call.args;
  const absStart = bodyOffset + nameOffset;
  const absEnd = absStart + (call.nameLength ?? name.length);
  const ranges = argumentRanges(call, bodyOffset);
  const decodeFailed = hasDecodingFailure(call);
  if (decodeFailed) {
    args.forEach((value, index) => {
      if (value === null) results.push({
        message: `Invalid escape in argument ${index + 1} of "${name}" — use four hexadecimal digits after \\u and complete any trailing escape`,
        severity: 'error',
        ...ranges[index],
      });
    });
  }

  // Deprecated check
  const deprecation = DEPRECATED.get(name);
  if (deprecation) {
    results.push({
      message: `Deprecated snippet "${name}": ${deprecation}`,
      severity: 'warning',
      startCol: absStart,
      endCol: absEnd,
    });
    return results;
  }

  // Unknown snippet
  const schema = SNIPPETS.get(name);
  if (!schema) {
    const suggestion = findClosest(name);
    results.push({
      message: suggestion
        ? `Unknown snippet "${name}". Did you mean "${suggestion}"?`
        : `Unknown snippet "${name}"`,
      severity: 'error',
      startCol: absStart,
      endCol: absEnd,
    });
    return results;
  }

  if (decodeFailed || exception) return results;

  // Debugging snippets should not appear in the live list
  if (schema.category === 'debugging') {
    results.push({
      message: `"${name}" is a debugging snippet and should not be used in the live list`,
      severity: 'warning',
      startCol: absStart,
      endCol: absEnd,
    });
  }

  // Read only by the BAS Chromium snippet bundle, ignored by the extension
  if (schema.category === 'chromium-pseudo') {
    results.push({
      message: `"${name}" is a Chromium partner pseudo-filter with no effect in the Adblock Plus extension`
        + (name === 'use-debug' ? ' (debug switch, should not be in the live list)' : ''),
      severity: 'warning',
      startCol: absStart,
      endCol: absEnd,
    });
  }

  const requiredArgs = schema.args.filter(a => a.required);

  const pairsIndex = schema.args.findIndex(a => a.pairs);
  const emptyRequired = schema.args.some((arg, index) => arg.nonEmpty && args[index] === '');
  const pairsError = pairsIndex !== -1 && !emptyRequired && args.length >= pairsIndex &&
    (args.length === pairsIndex || (args.length - pairsIndex) % 2 !== 0);
  if (pairsError) {
    results.push({
      message: `"${name}" needs property/value pairs (the snippet throws "Uneven pairs")`,
      severity: 'error',
      startCol: absStart,
      endCol: absEnd,
    });
  }

  // Missing required args
  if (!pairsError && args.length < requiredArgs.length) {
    results.push({
      message: `"${name}" requires ${requiredArgs.length} argument(s) but got ${args.length}`,
      severity: 'warning',
      startCol: absStart,
      endCol: absEnd,
    });
  }

  // Variadic max check
  const variadicArg = schema.args.find(a => a.variadic);
  if (variadicArg?.max !== undefined && args.length > variadicArg.max) {
    results.push({
      message: `"${name}" accepts at most ${variadicArg.max} argument(s) but got ${args.length}`,
      severity: 'warning',
      startCol: absStart,
      endCol: absEnd,
    });
  }

  // Too-many-args check for non-variadic snippets
  const maxArgs = schema.args.filter(arg => activeArgument(arg, args)).length;
  if (!variadicArg && args.length > maxArgs) {
    results.push({
      message: `"${name}" accepts at most ${maxArgs} argument(s) but got ${args.length}`,
      severity: 'warning',
      startCol: absStart,
      endCol: absEnd,
    });
  }

  // Arg-level validation: enum + demarcators
  const demarcatorRules = FORBIDDEN_DEMARCATORS[name];
  const invalidRegexes = malformedRegexArguments(call);

  for (let i = 0; i < args.length; i++) {
    const argSchema = argumentSchema(schema, i);
    if (!argSchema || (variadicArg?.max !== undefined && i >= variadicArg.max)) break;
    const argVal = args[i];
    if (argVal === null || argVal === undefined) continue;
    const { startCol: argStart, endCol: argEnd } = ranges[i];

    if (invalidRegexes.has(i)) {
      const exact = argVal === call.args[i] && argEnd - argStart === argVal.length;
      const spans = argSchema.regex === 'needle-tokens' && exact
        ? needleTokens(argVal).filter(t => isMalformedPattern(t.pattern, argSchema))
          .map(t => ({ startCol: argStart + t.start, endCol: argStart + t.start + t.pattern.length }))
        : [{ startCol: argStart, endCol: argEnd }];
      for (const span of spans) {
        results.push({
          message: `Malformed regex in "${argSchema.name}" of "${name}" — the snippets library treats it as literal text`,
          severity: 'warning',
          ...span,
        });
      }
    }

    if (argSchema.regex === 'needle-tokens') results.push(...needleWarnings(argVal, ranges[i]));

    if (argSchema.warnUnless && !argSchema.warnUnless.includes(argVal)) {
      results.push({
        message: `"${argSchema.name}" only reacts to "${argSchema.warnUnless[0]}" — "${argVal}" has no effect (one property per call)`,
        severity: 'warning',
        startCol: argStart,
        endCol: argEnd,
      });
    }

    if (argSchema.selector && argVal.trim() === '') {
      results.push({
        message: `'${argVal}' is not a valid selector for "${argSchema.name}" — the snippet throws and the filter does nothing`
          + (argSchema.selector === 'search' ? '; repeat the selector to search the same elements' : ''),
        severity: 'error',
        startCol: argStart,
        endCol: argEnd,
      });
    }

    if (argSchema.nonEmpty && argVal === '') {
      results.push({
        message: `'' is not a valid "${argSchema.name}" for "${name}" — the snippet throws and the filter does nothing`,
        severity: 'error',
        startCol: argStart,
        endCol: argEnd,
      });
    }

    if (name === 'simulate-mouse-event') {
      for (const finding of mouseEventArgFindings(argVal)) {
        results.push({ ...finding, startCol: argStart, endCol: argEnd });
      }
    }

    // Enum validation
    if (argSchema.enum && !enumIncludes(argSchema, argVal)) {
      results.push({
        message: `Invalid value "${argVal}" for "${argSchema.name}". Expected one of: ${argSchema.enum.join(', ')}`,
        severity: 'error',
        startCol: argStart,
        endCol: argEnd,
      });
    }

    const keyword = argSchema.keywords ? keywordTypo(argVal, argSchema.keywords) : null;
    if (keyword) {
      results.push({
        message: `"${argVal}" is not a value keyword, so the snippet uses it as a literal string. Did you mean "${keyword}"?`,
        severity: 'warning',
        startCol: argStart,
        endCol: argEnd,
      });
    }

    // Source-enforced format; non-empty values that fail it are silently ignored
    if (argSchema.pattern && argVal !== '' && !new RegExp(argSchema.pattern).test(argVal)) {
      results.push({
        message: `"${argSchema.name}" of "${name}" must match ${argSchema.pattern}, got "${argVal}" — the snippet ignores it`,
        severity: 'error',
        startCol: argStart,
        endCol: argEnd,
      });
    }

    // Numeric-only args — the snippet source enforces /^\d+$/ and silently no-ops otherwise
    if (argSchema.numeric && !/^\d+$/.test(argVal)) {
      results.push({
        message: `"${argSchema.name}" must be a non-negative integer, got "${argVal}"`,
        severity: 'error',
        startCol: argStart,
        endCol: argEnd,
      });
    }

    // Demarcator validation
    if (demarcatorRules) {
      for (const rule of demarcatorRules) {
        if (rule.argIndex === i) {
          for (const token of rule.tokens) {
            if (argVal.includes(token)) {
              const tokenPos = argVal.indexOf(token);
              const decoded = argVal !== call.args[i] || argEnd - argStart !== argVal.length;
              results.push({
                message: `"${token}" is not supported in the "${argSchema.name}" argument of "${name}"`,
                severity: 'error',
                startCol: decoded ? argStart : argStart + tokenPos,
                endCol: decoded ? argEnd : argStart + tokenPos + token.length,
              });
            }
          }
        }
      }
    }

  }

  results.push(...nestedCallFindings(schema, args, ranges));

  for (const [index, arg] of schema.args.entries()) {
    if (arg.when?.required && activeArgument(arg, args) && args[index] !== null && !args[index]) {
      results.push({
        message: `"${name}" in "${arg.when.equals}" mode requires "${arg.name}"`,
        severity: 'error',
        startCol: absStart,
        endCol: absEnd,
      });
    }
  }

  if (name === 'prevent-listener') {
    if (args.length >= 1 && args[0] === '' && !args[1]) {
      results.push({
        message: `"prevent-listener" needs an event type or a handler pattern`,
        severity: 'error',
        startCol: absStart,
        endCol: absEnd,
      });
    }
    const selector = args[2];
    const invalid = selector ? invalidPreventListenerSelector(selector) : null;
    if (invalid) {
      results.push({
        message: invalid.certain
          ? `Invalid selector "${selector}" for "prevent-listener" (${invalid.reason}) — the snippet throws and the filter does nothing`
          : `Selector "${selector}" for "prevent-listener" may be invalid (${invalid.reason}) — if the browser rejects it, the snippet throws`,
        severity: invalid.certain ? 'error' : 'warning',
        ...ranges[2],
      });
    }
  }

  // Race winners must be a positive integer
  if (name === 'race' && args[0] === 'start' && args.length > 1) {
    if (args[1] !== null && (!/^\d+$/.test(args[1]) || parseInt(args[1], 10) < 1)) {
      results.push({
        message: `"race" winners count must be a positive integer, got "${args[1]}"`,
        severity: 'error',
        startCol: absStart,
        endCol: absEnd,
      });
    }
  }

  return results;
}

// Replacement-text args (zero-based), where interior literal quotes (JSON fragments) are expected
export const REPLACEMENT_ARGS: Readonly<Record<string, number>> = {
  'blob-override': 1,
  'replace-fetch-response': 1,
  'replace-fetch-request': 1,
  'replace-xhr-response': 1,
  'replace-xhr-request': 1,
  'replace-outbound-value': 2,
  'replace-argument': 3,
  'event-override': 5,
};

export function detectDoubleQuotedArgs(body: string, calls: SnippetCall[], bodyOffset: number): LintResult[] {
  const results: LintResult[] = [];
  for (const call of calls) {
    const schema = SNIPPETS.get(call.name);
    for (const [index, off] of (call.argOffsets ?? []).entries()) {
      if (body[off.start - 1] === "'" || regexParts(call.args[index])) continue;
      const raw = body.slice(off.start, off.end);
      if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) continue;
      const arg = schema && argumentSchema(schema, index);
      if (REPLACEMENT_ARGS[call.name] === index && arg && activeArgument(arg, call.runtimeArgs ?? call.args) &&
          raw.slice(1, -1).includes('"')) continue;
      results.push({
        message: 'Double quotes around an argument are literal characters, possibly unintended — use single quotes to quote it',
        severity: 'warning',
        startCol: bodyOffset + off.start,
        endCol: bodyOffset + off.end,
      });
    }
  }
  return results;
}

/** Check quote sanity in a snippet chain body: unclosed quotes and quotes opening/closing mid-token */
export function validateSnippetBody(body: string, bodyOffset: number): LintResult[] {
  const results: LintResult[] = [];
  let escapedAt = -2; // escaped chars are literal content, not boundaries

  const midToken = (i: number) => {
    results.push({
      message: 'Quote in the middle of an argument — arguments should be fully quoted',
      severity: 'warning',
      startCol: bodyOffset + i,
      endCol: bodyOffset + i + 1,
    });
  };

  const { inQuote, quoteStart } = scanBody(body, {
    escape: i => { escapedAt = i + 1; },
    quoteOpen: i => { if (!isBoundary(body[i - 1]) || escapedAt === i - 1) midToken(i); },
    quoteClose: i => { if (!isBoundary(body[i + 1])) midToken(i); },
  });

  if (inQuote) {
    results.push({
      message: 'Unclosed single quote in snippet arguments',
      severity: 'warning',
      startCol: bodyOffset + quoteStart,
      endCol: bodyOffset + body.length,
    });
  }

  return results;
}

/** Unquoted args starting with "/" (regex or bare xpath) containing spaces or ";":
 *  ABP's tokenizer has no regex awareness — a space splits the argument and a ";"
 *  ends the whole command — silent divergence from how this linter parses them */
function unquotedSlash(body: string, from: number, to: number): number {
  let inQuote = false;
  for (let i = from; i < to; i++) {
    if (body[i] === '\\') { i++; continue; }
    if (body[i] === "'") inQuote = !inQuote;
    else if (!inQuote && body[i] === '/') return i;
  }
  return -1;
}

export function detectUnquotedRegexBreaks(body: string, calls: SnippetCall[], bodyOffset: number): LintResult[] {
  const results: LintResult[] = [];
  if (!body.includes('/')) return results;
  calls.forEach((call, index) => {
    if (!call.argOffsets) return;
    for (const off of call.argOffsets) {
      if (body[off.start] !== '/' || body[off.start - 1] === "'") continue;
      if (!unquotedRegexBreak(body.slice(off.start, off.end))) continue;
      results.push({
        message: 'ABP splits unquoted arguments on spaces (no regex awareness) — quote the argument or escape the spaces',
        severity: 'warning',
        startCol: bodyOffset + off.start,
        endCol: bodyOffset + off.end,
      });
    }
    const last = call.argOffsets[call.argOffsets.length - 1];
    const next = calls[index + 1];
    if (!last || !next || body[last.start] !== '/' || body[last.start - 1] === "'") return;
    if (body[last.end] !== ';' || /\s/.test(body[last.end + 1] ?? ' ')) return;
    if (SNIPPETS.has(next.name) || DEPRECATED.has(next.name)) return;
    if (body.slice(last.start + 1, last.end).replace(/\\[\s\S]/g, '').includes('/')) return;
    const close = unquotedSlash(body, next.nameOffset, calls[index + 2]?.nameOffset ?? body.length);
    if (close === -1) return;
    results.push({
      message: 'ABP splits the snippet chain at an unquoted ";" (no regex awareness) — quote the argument or escape it',
      severity: 'warning',
      startCol: bodyOffset + last.start,
      endCol: bodyOffset + close + 1,
    });
  });
  return results;
}

// adblockpluscore's singleCharacterEscapes only maps n/r/t; any other \X drops the backslash
const LOST_ESCAPE_CLASS_CHARS = new Set(['s', 'S', 'd', 'D', 'w', 'W', 'b', 'B']);
const LOST_ESCAPE_METACHARS = new Set(['.', '^', '$', '*', '+', '?', '(', ')', '[', ']', '|', '{', '}']);

function isRangeHyphen(pattern: string, index: number): boolean {
  const parts = regexParts(pattern);
  if (!parts) return false;
  try {
    const ast = new RegExpParser({ ecmaVersion: 2025 }).parsePattern(parts.source, 0, parts.source.length, {
      unicode: parts.flags.includes('u'),
      unicodeSets: parts.flags.includes('v'),
    });
    let found = false;
    visitRegExpAST(ast, {
      onCharacterClassRangeEnter(node) { if (node.min.end === index - 1) found = true; },
    });
    return found;
  } catch {
    return false;
  }
}

function isQuantifierBrace(pattern: string, index: number): boolean {
  const parts = regexParts(pattern);
  if (!parts) return false;
  let inClass = false;
  for (let i = 0; i < parts.source.length; i++) {
    const ch = parts.source[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '[') inClass = true;
    if (ch === ']') inClass = false;
    if (ch !== '{' || inClass) continue;
    const quantifier = /^\{\d+(?:,\d*)?\}/.exec(parts.source.slice(i));
    if (quantifier && (index === i + 1 || index === i + quantifier[0].length)) return true;
  }
  return false;
}

/** Regex-literal snippet args (quoted or not) where ABP's parser silently drops an unrecognized escape's backslash */
export function detectLostRegexEscapes(body: string, calls: SnippetCall[], bodyOffset: number): LintResult[] {
  const results: LintResult[] = [];
  if (!body.includes('\\')) return results;

  for (const call of calls) {
    if (!call.argOffsets || hasDecodingFailure(call)) continue;
    const schema = SNIPPETS.get(call.name);
    if (!schema) continue;
    const args = call.runtimeArgs ?? call.args;
    for (const [index, off] of call.argOffsets.entries()) {
      const arg = argumentSchema(schema, index);
      const value = args[index];
      if (!arg?.regex || value === null || value === undefined || !activeArgument(arg, args)) continue;
      const perToken = arg.regex === 'needle-tokens';
      if (!perToken && malformedRegexArguments(call).has(index)) continue;
      const raw = body.slice(off.start, off.end);
      const offsets: Array<{ start: number; end: number }> = [];
      if (decodeSnippetArgument(raw, offsets) !== value) continue;
      if (arg.regex === 'unflagged' && !value.endsWith('/')) continue;
      let patternOffset = 0;
      for (const pattern of regexPatterns(value, arg)) {
        const start = value.indexOf(pattern, patternOffset);
        patternOffset = start + pattern.length;
        if (!regexParts(pattern) || (perToken && isMalformedPattern(pattern, arg))) continue;
        for (let i = start; i < start + pattern.length; i++) {
          const span = offsets[i];
          if (span.end - span.start !== 2 || raw[span.start] !== '\\') continue;
          const next = raw[span.start + 1];
          const isClass = LOST_ESCAPE_CLASS_CHARS.has(next);
          const brace = next === '{' || next === '}';
          const isMeta = LOST_ESCAPE_METACHARS.has(next) &&
            (!brace || isQuantifierBrace(pattern, i - start));
          const isHyphen = next === '-' && isRangeHyphen(pattern, i - start);
          if (isClass || isMeta || isHyphen) {
            const abs = bodyOffset + off.start + span.start;
            results.push({
              message: isHyphen
                ? `Escaped "\\-" loses its backslash in ABP's snippet parser and becomes a range operator in the character class — use "\\\\-" for a literal hyphen`
                : isClass
                ? `Escaped "\\${next}" loses its backslash in ABP's snippet parser and becomes a literal "${next}" (regex class/boundary lost) — use "\\\\${next}" if that's intended`
                : `Escaped "\\${next}" loses its backslash in ABP's snippet parser and "${next}" becomes a live regex metacharacter — use "\\\\${next}" for a literal "${next}"`,
              severity: 'warning',
              startCol: abs,
              endCol: abs + 2,
            });
          }
        }
      }
    }
  }

  return results;
}

/** Warn on identical calls (same name + args) repeated within one chain; race start/stop is structural */
export function detectDuplicateCalls(calls: SnippetCall[], bodyOffset: number): LintResult[] {
  if (calls.some(hasDecodingFailure)) return [];
  const results: LintResult[] = [];
  const seen = new Set<string>();

  for (const call of calls) {
    if (call.name === 'race' || call.ambiguous) continue;
    const args = call.runtimeArgs ?? call.args;
    if (args.some(arg => arg === null)) continue;
    const key = JSON.stringify([call.name, args]);
    if (seen.has(key)) {
      const abs = bodyOffset + call.nameOffset;
      results.push({
        message: `Duplicate snippet call — identical "${call.name}" call already appears in this filter`,
        severity: 'warning',
        startCol: abs,
        endCol: abs + (call.nameLength ?? call.name.length),
      });
    } else {
      seen.add(key);
    }
  }

  return results;
}

/** Validate race block structure across a full snippet chain */
export function validateSnippetChain(calls: SnippetCall[], bodyOffset: number): LintResult[] {
  if (calls.some(hasDecodingFailure)) return [];
  const results: LintResult[] = [];

  let activeRace: SnippetCall | null = null;
  let hasAnyRace = false;

  // First pass: check race start/stop balance
  for (const call of calls) {
    if (call.name !== 'race') continue;
    hasAnyRace = true;
    const args = call.runtimeArgs ?? call.args;
    const abs = bodyOffset + call.nameOffset;
    if (args[0] === 'start') {
      if (activeRace) {
        results.push({
          message: '"race start" replaces the race that is still running',
          severity: 'warning',
          startCol: abs,
          endCol: abs + (call.nameLength ?? call.name.length),
        });
      }
      activeRace = call;
    } else if (isRaceEnd(args[0])) {
      if (!activeRace) {
        results.push({
          message: `"race ${args[0]}" without a matching "race start"`,
          severity: 'error',
          startCol: abs,
          endCol: abs + (call.nameLength ?? call.name.length),
        });
      }
      activeRace = null;
    }
  }

  if (activeRace) {
    const abs = bodyOffset + activeRace.nameOffset;
    results.push({
      message: '"race start" without a matching "race stop"',
      severity: 'error',
      startCol: abs,
      endCol: abs + (activeRace.nameLength ?? activeRace.name.length),
    });
  }

  // Second pass: check snippets inside race blocks
  if (hasAnyRace) {
    let inRace = false;
    for (const call of calls) {
      if (call.name === 'race') {
        const args = call.runtimeArgs ?? call.args;
        if (args[0] === 'start') inRace = true;
        else if (isRaceEnd(args[0])) inRace = false;
        continue;
      }
      if (!inRace) continue;

      const schema = SNIPPETS.get(call.name);
      if (!schema) continue; // already flagged as unknown by validateSnippetCall

      const supported =
        (schema.category === 'conditional-hiding' && !schema.noRace) ||
        schema.race ||
        call.name === 'skip-video' ||
        schema.category === 'debugging' ||
        schema.category === 'chromium-pseudo'; // presence flag only, never raced

      if (!supported) {
        const abs = bodyOffset + call.nameOffset;
        results.push({
          message: `"${call.name}" is not supported inside a race block`,
          severity: 'warning',
          startCol: abs,
          endCol: abs + (call.nameLength ?? call.name.length),
        });
      }
    }
  }

  return results;
}
