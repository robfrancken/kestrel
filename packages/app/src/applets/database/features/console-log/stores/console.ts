import type { ConsoleEntry } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// Every statement the core sends (console.entry, spec 02 §5.20), for this window. The core broadcasts them, so the
// store listens from startup and keeps the last MAX_ENTRIES across all connections; the panel shows the active one.

export const MAX_ENTRIES = 5000;

export const useConsoleLogStore = defineStore('console-log', () => {
  /** Oldest first. Replaced, never mutated, so a shallow ref is enough. */
  const entries = shallowRef<readonly ConsoleEntry[]>([]);
  let pending: ConsoleEntry[] = [];
  let scheduled = false;

  function flush(): void {
    scheduled = false;
    if (pending.length === 0) return;
    const next = entries.value.concat(pending);
    pending = [];
    entries.value = next.length > MAX_ENTRIES ? next.slice(next.length - MAX_ENTRIES) : next;
  }

  /** Bursts (introspection, a SQL file) arrive many per tick: they are appended once per microtask. */
  function add(entry: ConsoleEntry): void {
    pending.push(entry);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(flush);
  }

  /** Clears one connection's entries, or all of them. */
  function clear(connectionId?: string): void {
    flush();
    entries.value =
      connectionId === undefined ? [] : entries.value.filter((e) => e.connectionId !== connectionId);
  }

  return { entries, add, clear };
});
