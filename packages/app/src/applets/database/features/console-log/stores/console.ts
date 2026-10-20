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
  let frame: number | null = null;

  function flush(): void {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    if (pending.length === 0) return;
    const next = entries.value.concat(pending);
    pending = [];
    entries.value = next.length > MAX_ENTRIES ? next.slice(next.length - MAX_ENTRIES) : next;
  }

  /**
   * Each port message is a task of its own, so a SQL file's statements arrive one per task. They are applied once per
   * animation frame, so the panel redraws once per frame, not once per statement (ROB-137).
   */
  function add(entry: ConsoleEntry): void {
    pending.push(entry);
    // A hidden window draws no frames, so nothing is applied: drop what the list couldn't keep anyway.
    if (pending.length >= 2 * MAX_ENTRIES) pending.splice(0, pending.length - MAX_ENTRIES);
    frame ??= requestAnimationFrame(flush);
  }

  /** Clears one connection's entries, or all of them. */
  function clear(connectionId?: string): void {
    flush();
    entries.value =
      connectionId === undefined ? [] : entries.value.filter((e) => e.connectionId !== connectionId);
  }

  return { entries, add, clear };
});
