import type { LintResult } from '../types';

const CSS_VALIDATION_WHITELIST: ReadonlyArray<string | RegExp> = [
  'inherit', 'initial', 'none', 'revert', 'revert-layer', 'unset', /^#[0-9a-f]{3,8}$/, 'currentcolor',
  /^[+-]?(\d+(\.\d+)?|\.\d+)(e[+-]?\d+)?(cm|mm|q|in|pc|pt|px|em|ex|ch|rem|lh|rlh|vw|vh|vmin|vmax|vb|vi|svw|svh|lvw|lvh|dvw|dvh|%|fr)?$/,
  'absolute', 'all', 'auto', 'block', 'both', 'clip', 'collapse', 'contain', 'dashed', 'default', 'dotted',
  'double', 'element', 'fit-content', 'fixed', 'flex', 'flow-root', 'flow', 'grid', 'groove', 'hidden',
  'inline-block', 'inline-flex', 'inline-grid', 'inline-table', 'inline', 'inset', 'left', 'list-item',
  'max-content', 'min-content', 'outset', 'pointer', 'relative', 'ridge', 'right', 'ruby', 'scroll', 'solid',
  'static', 'sticky', 'table-row', 'table', 'text', 'thin', 'transparent', 'true', 'visible',
];

export const PROPERTY_NAME = /^-?[a-z]+(?:-[a-z]+)*$/;
const ACTION_BLOCK = /^(.*[^ ]) +\{([^{]*)\}$/;

export function splitBraceBlock(body: string): { selector: string; inner: string } | null {
  const close = body.trimEnd().length - 1;
  if (close < 0 || body[close] !== '}') return null;
  const lastSemi = body.lastIndexOf(';', close - 1);
  const prevSemi = lastSemi > 0 ? body.lastIndexOf(';', lastSemi - 1) : -1;
  const tailBlank = lastSemi !== -1 && body.slice(lastSemi + 1, close).trim() === '';
  const colonAfterLast = lastSemi === -1 ? -1 : body.indexOf(':', lastSemi + 1);
  const colonAfterPrev = prevSemi === -1 ? -1 : body.indexOf(':', prevSemi + 1);
  let firstColon = -1;
  let scanned = close;
  for (let open = body.lastIndexOf('{', close - 1); open > 0; open = body.lastIndexOf('{', open - 1)) {
    for (let k = scanned - 1; k > open; k--) if (body[k] === ':') firstColon = k;
    scanned = open + 1;
    if (body[open - 1] !== ' ') continue;
    const semiInside = lastSemi > open;
    const colon = semiInside ? colonAfterLast : firstColon;
    const colonBeforeSemi = prevSemi > open ? colonAfterPrev : firstColon;
    if ((colon !== -1 && colon < close - 1)
      || (semiInside && tailBlank && colonBeforeSemi !== -1 && colonBeforeSemi < lastSemi - 1)) {
      return { selector: body.slice(0, open), inner: body.slice(open + 1, close) };
    }
  }
  return null;
}

function rawSelectorEnd(body: string, normalizedLength: number): number {
  let i = 0;
  while (i < body.length && /\s/.test(body[i])) i++;
  for (let kept = 0; i < body.length && kept < normalizedLength; i++) {
    if (!/[^\S ]/.test(body[i])) kept++;
  }
  return i;
}

function trimSpaces(action: string): string {
  if (!action.includes(':')) return '';
  let [key, value] = action.split(':');
  value = value.replace('!important', '');
  return key.trimStart().trimEnd() + ':' + value.trimStart().trimEnd() + ';';
}

function formatInnerCurlyBraceText(actionBody: string): string {
  let formatted = '';
  for (const action of actionBody.split(';')) {
    if (action) formatted += trimSpaces(action);
  }
  return formatted;
}

export function normalizeContentBody(body: string): string {
  body = body.replace(/[^\S ]+/g, '');
  if (!body.includes(' ')) return body;
  const block = splitBraceBlock(body);
  return block ? block.selector.trim() + ' {' + formatInnerCurlyBraceText(block.inner) + '}' : body.trim();
}

function extractCSSProperties(propertiesList: string): Record<string, string> {
  const importantFlag = '!important';
  const css: Record<string, string> = Object.create(null);
  for (const property of propertiesList.split(';')) {
    if (!property) continue;
    const colonIndex = property.indexOf(':');
    let name = colonIndex < 0 ? property : property.substring(0, colonIndex);
    let value = colonIndex < 0 ? '' : property.substring(colonIndex + 1);
    name = name.trim();
    value = value.trim();
    if (value.endsWith(importantFlag)) {
      value = value.substring(0, value.length - importantFlag.length).trimEnd();
    }
    css[name] = value;
  }
  return css;
}

function verifyCSSPropertyValue(value: string): boolean {
  const subvalues = value.split(' ').filter(subvalue => subvalue.length > 0);
  if (subvalues.length === 0) return false;
  return subvalues.every(subvalue => CSS_VALIDATION_WHITELIST.some(valid =>
    valid instanceof RegExp ? valid.test(subvalue) : valid === subvalue));
}

function rejectedDeclaration(css: Record<string, string>): string | null {
  const names = Object.keys(css);
  if (names.length === 0) return '';
  for (const name of names) {
    if (!PROPERTY_NAME.test(name) || !verifyCSSPropertyValue(css[name])) {
      return css[name] ? `${name}: ${css[name]}` : name;
    }
  }
  return null;
}

function isEscaped(text: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) slashes++;
  return slashes % 2 === 1;
}

function unspacedActionBrace(body: string): number {
  const text = body.trimEnd();
  const close = text.length - 1;
  if (text[close] !== '}' || isEscaped(text, close)) return -1;
  const open = text.lastIndexOf('{', close);
  if (open <= 0 || isEscaped(text, open) || text[open - 1] === ' ') return -1;
  return open;
}

export function checkActionBlock(body: string, bodyOffset: number): { selector: string; results: LintResult[] } {
  const blockEnd = bodyOffset + body.length;
  const match = ACTION_BLOCK.exec(normalizeContentBody(body));
  if (match) {
    const [, normalizedSelector, propertiesList] = match;
    const selectorEnd = rawSelectorEnd(body, normalizedSelector.length);
    const selector = body.slice(0, selectorEnd);
    const properties = propertiesList.toLowerCase();
    if (properties.includes('remove:true;')) return { selector, results: [] };
    const rejected = rejectedDeclaration(extractCSSProperties(properties));
    if (rejected === null) return { selector, results: [] };
    return {
      selector,
      results: [{
        message: 'ABP rejects this action block (filter_elemhide_invalid_inline_css): '
          + (rejected.trim() ? `"${rejected}"` : 'the block is empty'),
        severity: 'error',
        startCol: bodyOffset + body.indexOf('{', selectorEnd),
        endCol: blockEnd,
      }],
    };
  }

  const block = body.includes(' ') ? splitBraceBlock(body.replace(/[^\S ]+/g, '')) : null;
  if (block?.selector.trim()) {
    const selectorEnd = rawSelectorEnd(body, block.selector.trim().length);
    return {
      selector: body.slice(0, selectorEnd),
      results: [{
        message: 'ABP reads the braces as part of the selector — an action block cannot contain "{"',
        severity: 'error',
        startCol: bodyOffset + body.indexOf('{', selectorEnd),
        endCol: blockEnd,
      }],
    };
  }

  const brace = unspacedActionBrace(body);
  if (brace === -1) return { selector: body, results: [] };
  return {
    selector: body.slice(0, brace),
    results: [{
      message: 'ABP needs a space before "{" — without it the braces are read as part of the selector',
      severity: 'error',
      startCol: bodyOffset + brace,
      endCol: blockEnd,
    }],
  };
}
