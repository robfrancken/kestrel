import type { ShallowRef } from 'vue';

/** Runs `run` with `id` in the busy set, and takes it out again however `run` ends. */
export async function whileBusy(
  busy: ShallowRef<ReadonlySet<string>>,
  id: string,
  run: () => Promise<void>,
): Promise<void> {
  busy.value = new Set([...busy.value, id]);
  try {
    await run();
  } finally {
    busy.value = new Set([...busy.value].filter((each) => each !== id));
  }
}
