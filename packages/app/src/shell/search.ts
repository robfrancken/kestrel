import { suiteError } from '@suite/contracts';
import { shallowRef } from 'vue';

import type { SearchService, SearchSourceDefinition } from './types';

// Search's sources (UI design pass principle 9, UI-19; board ShellPalette): the things features let the palette find
// by name, such as databases, sites, scratchpads and Servers, each source registered by the feature that owns them.

export interface Search extends SearchService {
  /** The sources, by id. Reactive. */
  readonly sources: ReadonlyMap<string, SearchSourceDefinition>;
}

export function createSearch(): Search {
  const sources = shallowRef<ReadonlyMap<string, SearchSourceDefinition>>(new Map());
  return {
    get sources() {
      return sources.value;
    },
    source(definition) {
      if (sources.value.has(definition.id))
        throw suiteError('INTERNAL', `Search already has a source "${definition.id}"`);
      sources.value = new Map(sources.value).set(definition.id, definition);
      return () => {
        if (sources.value.get(definition.id) !== definition) return;
        const next = new Map(sources.value);
        next.delete(definition.id);
        sources.value = next;
      };
    },
  };
}
