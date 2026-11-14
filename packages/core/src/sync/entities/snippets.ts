import {
  SnippetSchema,
  SNIPPETS_MAX,
  SNIPPETS_TOTAL_BODY_MAX,
  suiteError,
  type Snippet,
} from '@suite/contracts';
import type { z } from 'zod';

import type { AdapterContext, EntityAdapter } from './types';

// Snippets (WP 5.20 plan §3.1): `snippets.library` split into one file per snippet and merged back into it, within
// SNIPPETS_MAX and the bodies' total. A snippet that doesn't fit is refused (and counted by the engine).

const PortableSnippetSchema = SnippetSchema.omit({ id: true });
export type PortableSnippet = z.output<typeof PortableSnippetSchema>;

const library = (ctx: AdapterContext): Snippet[] => ctx.store.settings.get()['snippets.library'];
const save = (ctx: AdapterContext, snippets: Snippet[]): void =>
  void ctx.store.settings.set('snippets.library', snippets);

export const snippetsAdapter: EntityAdapter<PortableSnippet> = {
  kind: 'snippet',
  list: (ctx) => new Map(library(ctx).map((snippet) => [snippet.id, PortableSnippetSchema.parse(snippet)])),
  parse: (_id, data) => PortableSnippetSchema.parse(data),
  apply(ctx, id, incoming) {
    const current = library(ctx);
    const at = current.findIndex((snippet) => snippet.id === id);
    const next = at === -1 ? [...current, { ...incoming, id }] : current.with(at, { ...incoming, id });
    if (next.length > SNIPPETS_MAX) throw suiteError('INVALID_INPUT', 'The snippets library is full');
    if (next.reduce((sum, snippet) => sum + snippet.body.length, 0) > SNIPPETS_TOTAL_BODY_MAX)
      throw suiteError('INVALID_INPUT', "The snippets' bodies would be too long together");
    save(ctx, next);
  },
  remove: (ctx, id) =>
    save(
      ctx,
      library(ctx).filter((snippet) => snippet.id !== id),
    ),
  name: (_id, data) => data.name,
};
