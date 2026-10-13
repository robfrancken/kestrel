import type { CoreServices, OriginPort } from '../services';

// Applet-agnostic lifecycle hooks (run-code design §10): start.ts tells every registered applet when a window goes
// away and when the core closes, so an applet's core code can stop what that window (or anything) still runs. Shared
// code never imports an applet; applets register here.

export interface LifecycleHooks {
  releaseOrigin?(origin: OriginPort): void | Promise<void>;
  close?(): void;
}

const registered = new WeakMap<CoreServices, Set<LifecycleHooks>>();

/** Registers hooks for this core; returns the function that unregisters them. */
export function onLifecycle(services: CoreServices, hooks: LifecycleHooks): () => void {
  let set = registered.get(services);
  if (!set) {
    set = new Set();
    registered.set(services, set);
  }
  set.add(hooks);
  return () => {
    registered.get(services)?.delete(hooks);
  };
}

const errorName = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

/** A window went away: every hook runs, even when one throws. */
export async function releaseOriginHooks(services: CoreServices, origin: OriginPort): Promise<void> {
  for (const hooks of [...(registered.get(services) ?? [])]) {
    try {
      await hooks.releaseOrigin?.(origin);
    } catch (error) {
      services.logger.warn('A lifecycle hook failed to release a window', { error: errorName(error) });
    }
  }
}

/** The core is closing: every hook runs, even when one throws. */
export function closeHooks(services: CoreServices): void {
  for (const hooks of [...(registered.get(services) ?? [])]) {
    try {
      hooks.close?.();
    } catch (error) {
      services.logger.warn('A lifecycle hook failed on close', { error: errorName(error) });
    }
  }
}
