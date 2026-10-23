import { describe, expect, it } from 'vitest';

import { PULL_CHECKBOXES_MAX, pullCheckboxes } from '../index';

// Review Phase 2 plan §3.6: the pull request's own `- [ ]` lines become steps. The body is the author's text, so the
// parser is bounded and keeps only plain titles; ticked boxes count as empty ones (the author's tick isn't a result).

describe('pullCheckboxes (review Phase 2 plan §3.6)', () => {
  it('reads empty and ticked boxes from bullet and numbered lists', () => {
    const body = [
      'Adds **Refund selected** to the orders list.',
      '',
      '- [ ] Refunds two orders at once',
      '* [x] Sends one email per order',
      '+ [X] Keeps the order open after a partial refund',
      '1. [ ] Totals update without a reload',
      '2) [ ] The refund shows in the history',
      '  - [ ] Nested two spaces in',
      '    - [ ] Nested four spaces in, as GitHub nests tasks',
    ].join('\n');
    expect(pullCheckboxes(body)).toEqual([
      'Refunds two orders at once',
      'Sends one email per order',
      'Keeps the order open after a partial refund',
      'Totals update without a reload',
      'The refund shows in the history',
      'Nested two spaces in',
      'Nested four spaces in, as GitHub nests tasks',
    ]);
  });

  it('reads CRLF bodies and collapses whitespace inside a title', () => {
    expect(pullCheckboxes('- [ ]   Refund   two\torders  \r\n- [ ] Second\r\n')).toEqual([
      'Refund two orders',
      'Second',
    ]);
  });

  it('skips lines that only look like checkboxes', () => {
    const body = [
      '-[ ] no space after the bullet',
      '- [] no space in the box',
      '- [ ]',
      '- [ ]    ',
      '- [y] another letter',
      'Text - [ ] in the middle of a line',
    ].join('\n');
    expect(pullCheckboxes(body)).toEqual([]);
  });

  it('skips boxes inside fenced code blocks and HTML comments, as PR templates use them', () => {
    const body = [
      '<!-- Tick what you tested:',
      '- [ ] Inside the template comment',
      '-->',
      '- [ ] After the comment',
      '```md',
      '- [ ] Inside backticks',
      '```',
      '~~~~',
      '- [ ] Inside tildes',
      '```',
      '- [ ] Still inside: a fence closes only with its own character and length',
      '~~~~',
      '<!-- one-line comment --> - [ ] not at the start',
      '- [ ] Last <!-- trailing comment -->',
    ].join('\n');
    expect(pullCheckboxes(body)).toEqual(['After the comment', 'Last']);
  });

  it('keeps hostile text as plain text: it is escaped where it is posted', () => {
    // Review focus 4: the mention and the HTML stay text here; markdown.ts neutralises and escapes them when posting.
    expect(pullCheckboxes('- [ ] @acme/qa check <img src=x onerror=alert(1)>')).toEqual([
      '@acme/qa check <img src=x onerror=alert(1)>',
    ]);
  });

  it('removes control characters, cuts long titles and drops repeats', () => {
    const long = 'x'.repeat(300);
    const titles = pullCheckboxes(
      `- [ ] Bell\u0007 and\u200b zero-width\n- [ ] ${long}\n- [ ] Same\n- [x] Same`,
    );
    expect(titles[0]).toBe('Bell and zero-width');
    expect(titles[1]).toHaveLength(200);
    expect(titles[1]!.endsWith('…')).toBe(true);
    expect(titles.slice(2)).toEqual(['Same']);
  });

  it(`keeps at most ${PULL_CHECKBOXES_MAX}`, () => {
    const body = Array.from({ length: 80 }, (_, n) => `- [ ] Step ${n}`).join('\n');
    const titles = pullCheckboxes(body);
    expect(titles).toHaveLength(PULL_CHECKBOXES_MAX);
    expect(titles.at(-1)).toBe(`Step ${PULL_CHECKBOXES_MAX - 1}`);
  });

  it('reads nothing from an empty body', () => {
    expect(pullCheckboxes('')).toEqual([]);
  });
});
