import type { LocalUiRoute } from '@suite/egress';

import type { CoreServices } from '#core/services';

// #886's follow-up: the local web UIs the router serves behind its Host check, by where they come from: the native
// instances, and the sites' generated Compose services. Each source replaces its own; the sites service, which owns the
// router, sends all of them to it as they change.

export type LocalUiSource = 'native' | 'generated';

export interface LocalUis {
  set(source: LocalUiSource, routes: readonly LocalUiRoute[]): void;
  /** Every source's routes. */
  all(): LocalUiRoute[];
  onChange(listener: () => void): void;
}

export function createLocalUis(): LocalUis {
  const routes = new Map<LocalUiSource, LocalUiRoute[]>();
  const listeners: (() => void)[] = [];
  return {
    set(source, next) {
      routes.set(source, [...next]);
      for (const listener of listeners) listener();
    },
    all: () => [...routes.values()].flat(),
    onChange: (listener) => void listeners.push(listener),
  };
}

const cores = new WeakMap<CoreServices, LocalUis>();

/** The core's local UIs, made on first use. */
export function localUisOf(core: CoreServices): LocalUis {
  let found = cores.get(core);
  if (!found) {
    found = createLocalUis();
    cores.set(core, found);
  }
  return found;
}
