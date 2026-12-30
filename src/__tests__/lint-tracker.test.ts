import { describe, it, expect } from 'vitest';
import { LintTracker } from '../lint-tracker';

describe('LintTracker', () => {
  const counter = () => {
    let runs = 0;
    return { lint: () => { runs++; }, runs: () => runs };
  };

  it('lints a document version once', () => {
    const tracker = new LintTracker();
    const c = counter();
    tracker.run('file:///a.txt', 1, false, c.lint);
    tracker.run('file:///a.txt', 1, false, c.lint);
    tracker.run('file:///a.txt', 2, false, c.lint);
    expect(c.runs()).toBe(2);
  });

  it('allows an explicit refresh of the same version', () => {
    const tracker = new LintTracker();
    const c = counter();
    tracker.run('file:///a.txt', 1, false, c.lint);
    tracker.run('file:///a.txt', 1, true, c.lint);
    expect(c.runs()).toBe(2);
  });

  it('retries the same version after a failed pass', () => {
    const tracker = new LintTracker();
    const c = counter();
    expect(() => tracker.run('file:///a.txt', 1, false, () => { throw new Error('read failed'); })).toThrow('read failed');
    tracker.run('file:///a.txt', 1, false, c.lint);
    expect(c.runs()).toBe(1);
  });

  it('retries after a failed forced refresh of a linted version', () => {
    const tracker = new LintTracker();
    const c = counter();
    tracker.run('file:///a.txt', 1, false, c.lint);
    expect(() => tracker.run('file:///a.txt', 1, true, () => { throw new Error('read failed'); })).toThrow();
    tracker.run('file:///a.txt', 1, false, c.lint);
    expect(c.runs()).toBe(2);
  });

  it('lints again after a document is forgotten', () => {
    const tracker = new LintTracker();
    const c = counter();
    tracker.run('file:///a.txt', 1, false, c.lint);
    tracker.forget('file:///a.txt');
    tracker.run('file:///a.txt', 1, false, c.lint);
    expect(c.runs()).toBe(2);
  });

  it('tracks documents separately', () => {
    const tracker = new LintTracker();
    const c = counter();
    tracker.run('file:///a.txt', 1, false, c.lint);
    tracker.run('file:///b.txt', 1, false, c.lint);
    expect(c.runs()).toBe(2);
  });
});
