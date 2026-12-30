import { describe, it, expect } from 'vitest';
import { checkEmptyBody, checkGenericBodyLength, validateCosmeticSelector } from '../validators/cosmetic';

/** mirrors extension.ts's cosmetic wiring */
function lintCosmeticLine(domains: string[], body: string) {
  const results = [];
  const emptyBody = checkEmptyBody(body, '##', 0);
  if (emptyBody) {
    results.push(emptyBody);
  } else {
    const tooGeneric = checkGenericBodyLength(domains, body, 0);
    if (tooGeneric) results.push(tooGeneric);
  }
  results.push(...validateCosmeticSelector(body, 0));
  return results;
}

describe('validateCosmeticSelector', () => {
  it('returns no errors for a valid selector', async () => {
    expect(await validateCosmeticSelector('.ad-banner', 0)).toHaveLength(0);
  });

  it('returns no errors for a valid compound selector', async () => {
    expect(await validateCosmeticSelector('div.ad > span[data-ad]', 0)).toHaveLength(0);
  });

  it('warns on malformed CSS selector', async () => {
    const results = await validateCosmeticSelector('div[invalid', 0);
    expect(results[0].severity).toBe('warning');
    expect(results[0].message).toContain('Malformed CSS selector');
  });

  it('errors on selector starting with @', async () => {
    const results = await validateCosmeticSelector('@media screen', 0);
    expect(results).toHaveLength(1);
    expect(results[0].severity).toBe('error');
    expect(results[0].message).toContain('@');
  });

  it('reports correct range for @ selector with leading whitespace', async () => {
    const results = await validateCosmeticSelector('  @.ad', 5);
    expect(results[0].startCol).toBe(7);
    expect(results[0].endCol).toBe(11);
  });

  it('passes with { remove: true; } action', async () => {
    expect(await validateCosmeticSelector('.ad { remove: true; }', 0)).toHaveLength(0);
  });

  it('passes with CSS declarations alongside remove: true', async () => {
    expect(await validateCosmeticSelector('.ad { margin: 0; remove: true; }', 0)).toHaveLength(0);
  });

  it('passes with inline CSS action block', async () => {
    expect(await validateCosmeticSelector('.navigation--has-subnav { top: 0; }', 0)).toHaveLength(0);
  });

  it('passes with multiple CSS declarations in action block', async () => {
    expect(await validateCosmeticSelector('.aside { margin: 0; background: none }', 0)).toHaveLength(0);
  });

  it.each(['.ad { }', '.ad {}'])('errors on empty action block %s', async body => {
    const results = await validateCosmeticSelector(body, 0);
    expect(results).toHaveLength(1);
    expect(results[0].severity).toBe('error');
    expect(results[0].message).toContain('the block is empty');
  });

  it('returns no errors for empty selector', async () => {
    expect(await validateCosmeticSelector('', 0)).toHaveLength(0);
  });

  it('warns on malformed selector in hiding-exception (#@#)', async () => {
    const results = await validateCosmeticSelector('div[invalid', 0);
    expect(results.some(r => r.severity === 'warning' && r.message.includes('Malformed'))).toBe(true);
  });

  it('passes valid selector in hiding-exception (#@#)', async () => {
    expect(await validateCosmeticSelector('.ad-banner', 0)).toHaveLength(0);
  });

  it('passes when attribute value contains braces', async () => {
    expect(await validateCosmeticSelector('div[data-x="val{x}"] { display: none }', 0)).toHaveLength(0);
  });

  it('passes display: none !important', async () => {
    expect(await validateCosmeticSelector('div { display: none !important }', 0)).toHaveLength(0);
  });

  it.each([
    ['div { --custom: value }', '"--custom: value"'],
    ['div { display none }', '"display none"'],
    ['div { display: }', '"display"'],
    ['div { : none }', '": none"'],
    ["div { background-image: url('a;b.png') }", '"background-image: url(\'a"'],
    ['.ad { color: red; }', '"color: red"'],
    ['.ad { rgb(0,0,0) }', '"rgb(0,0,0)"'],
  ])('errors on action block ABP rejects: %s', async (body, declaration) => {
    const results = await validateCosmeticSelector(body, 0);
    expect(results).toHaveLength(1);
    expect(results[0].severity).toBe('error');
    expect(results[0].message).toBe(`ABP rejects this action block (filter_elemhide_invalid_inline_css): ${declaration}`);
  });

  it('marks the action block range', async () => {
    const [result] = await validateCosmeticSelector('.ad { color: red; }', 5);
    expect([result.startCol, result.endCol]).toEqual([9, 24]);
  });

  it.each([
    '.ad { color: #f00 }',
    '.ad { remove: true }',
    '.ad {remove:true;}',
    '.ad { broken; display: none; }',
    '.ad { color: red; color: #fff; }',
    '.ad { height: 250px !important; width: 30%; }',
  ])('passes action block ABP accepts: %s', async body => {
    expect(await validateCosmeticSelector(body, 0)).toHaveLength(0);
  });

  it.each(['.ad{remove:true;}', '.ad\t{display: none}'])('errors when no space precedes the action block: %s', async body => {
    const results = await validateCosmeticSelector(body, 2);
    expect(results).toHaveLength(1);
    expect(results[0].severity).toBe('error');
    expect(results[0].message).toContain('needs a space before "{"');
    expect(results[0].startCol).toBe(2 + body.indexOf('{'));
  });

  it('passes escaped braces in a class name', async () => {
    expect(await validateCosmeticSelector('.ad\\{x\\}', 0)).toHaveLength(0);
  });
});

describe('checkGenericBodyLength (filter_elemhide_not_specific_enough)', () => {
  it('errors on a generic 2-char body', () => {
    const r = checkGenericBodyLength([], 'ad', 2);
    expect(r).not.toBeNull();
    expect(r!.severity).toBe('error');
    expect(r!.startCol).toBe(2);
    expect(r!.endCol).toBe(4);
  });

  it('errors on a generic hiding-exception short body (ABP applies it to #@# too)', () => {
    expect(checkGenericBodyLength([], '.x', 3)).not.toBeNull();
  });

  it('accepts a generic 3-char body', () => {
    expect(checkGenericBodyLength([], '.ad', 2)).toBeNull();
  });

  it('accepts a short body when a restricting domain is present', () => {
    expect(checkGenericBodyLength(['example.com'], 'ad', 13)).toBeNull();
  });

  it('still errors when only a negated domain is present', () => {
    expect(checkGenericBodyLength(['~example.com'], 'ad', 14)).not.toBeNull();
  });

  it('counts the trimmed length, as ABP normalizes the body first', () => {
    expect(checkGenericBodyLength([], ' .a', 2)).not.toBeNull();
    expect(checkGenericBodyLength([], ' .ab', 2)).toBeNull();
  });
});

describe('checkEmptyBody', () => {
  it('errors on an empty body with a restricting domain (example.com##)', () => {
    const r = checkEmptyBody('', '##', 12);
    expect(r).not.toBeNull();
    expect(r!.severity).toBe('error');
    expect(r!.message).toContain('##');
  });

  it('errors on an empty body for #?#', () => {
    expect(checkEmptyBody('', '#?#', 12)).not.toBeNull();
  });

  it('errors on an empty body for #@#', () => {
    expect(checkEmptyBody('', '#@#', 12)).not.toBeNull();
  });

  it('errors on a whitespace-only body', () => {
    expect(checkEmptyBody('   ', '##', 12)).not.toBeNull();
  });

  it('accepts a non-empty body', () => {
    expect(checkEmptyBody('.ad', '##', 12)).toBeNull();
  });
});

describe('report-2026-08-25 §6 regression contract (verified NOT gaps, cosmetic path)', () => {
  it('##.ad', () => {
    expect(lintCosmeticLine([], '.ad')).toHaveLength(0);
  });

  it('#@#.ad', () => {
    expect(lintCosmeticLine([], '.ad')).toHaveLength(0);
  });

  it('example.com##:has(.x)', () => {
    expect(lintCosmeticLine(['example.com'], ':has(.x)')).toHaveLength(0);
  });
});
