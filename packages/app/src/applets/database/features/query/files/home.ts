import { shallowRef } from 'vue';

// The home folder, for showing paths with `~` (database 1.x §6.1). The core reports it (app.info); the feature sets
// it once at setup.

const home = shallowRef<string | null>(null);

/** Reactive. */
export const fileHome = (): string | null => home.value;

export function setFileHome(value: string | null): void {
  home.value = value;
}
