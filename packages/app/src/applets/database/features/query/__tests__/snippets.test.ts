import type { Snippet } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { completionSnippets } from '../composables/snippets';

// The snippets a query tab's editor offers in completion (WP 5.13, SNIP-1), from the setting snippets.library. The
// query feature reads the setting itself: features never import each other.

const snippet = (id: string, extra: Partial<Snippet> = {}): Snippet => ({
  id,
  name: `Snippet ${id}`,
  prefix: id,
  description: '',
  body: `SELECT '${id}'`,
  connectionId: null,
  ...extra,
});

describe('completionSnippets', () => {
  it("offers every connection's snippets and the tab connection's own, with a prefix", () => {
    const library = [
      snippet('all', { description: 'For everyone' }),
      snippet('mine', { connectionId: 'c1' }),
      snippet('theirs', { connectionId: 'c2' }),
      snippet('panel', { prefix: null }),
    ];
    expect(completionSnippets(library, 'c1')).toEqual([
      { prefix: 'all', name: 'Snippet all', body: "SELECT 'all'", description: 'For everyone' },
      { prefix: 'mine', name: 'Snippet mine', body: "SELECT 'mine'" },
    ]);
    expect(completionSnippets(library, null).map((s) => s.prefix)).toEqual(['all']);
  });

  it("lets the connection's snippet win over an all-connections one with the same prefix", () => {
    const library = [snippet('g', { prefix: 'SEL' }), snippet('c', { prefix: 'sel', connectionId: 'c1' })];
    expect(completionSnippets(library, 'c1')).toEqual([
      { prefix: 'sel', name: 'Snippet c', body: "SELECT 'c'" },
    ]);
  });
});
