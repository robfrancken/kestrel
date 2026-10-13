import type { ShallowRef } from 'vue';

// Keys typed between Mod+P and the palette's input taking focus (the palette loads with the first Mod+P) would
// otherwise land wherever focus was and be lost. Until the input has focus, plain keys edit the palette's text,
// Enter is held for the results, and Escape closes it. Shortcuts with Ctrl, Cmd or Alt pass through untouched.

export interface TypeaheadTarget {
  open: ShallowRef<boolean>;
  query: ShallowRef<string>;
  /** Whether the palette's input has focus; keys then go to it. */
  focused: ShallowRef<boolean>;
  /** An Enter waiting to run the highlighted item once the results for the current text are in. */
  enter: ShallowRef<{ modified: boolean } | null>;
}

export interface Typeahead {
  /** Holds keys for the palette until its input has focus; does nothing while already holding them. */
  start(): void;
  stop(): void;
}

export function createTypeahead(target: TypeaheadTarget, root: Window = window): Typeahead {
  let active = false;
  const stop = (): void => {
    if (!active) return;
    active = false;
    root.removeEventListener('keydown', onKeyDown, true);
  };
  function onKeyDown(event: KeyboardEvent): void {
    if (!target.open.value || target.focused.value) return stop();
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.key === 'Enter') target.enter.value = { modified: false };
    else if (event.key === 'Escape') target.open.value = false;
    else if (event.key === 'Backspace') target.query.value = target.query.value.slice(0, -1);
    else if (event.key.length === 1) target.query.value += event.key;
    else return;
    event.preventDefault();
    event.stopPropagation();
    if (!target.open.value) stop();
  }
  return {
    start() {
      if (active) return;
      active = true;
      root.addEventListener('keydown', onKeyDown, true);
    },
    stop,
  };
}
