import type { EnvironmentTag } from '@suite/contracts';
import type { InjectionKey } from 'vue';

// The palette frame (design-language design §3 item 6): the command palette and Open Anything draw through it.

/**
 * Footer keycaps and what they do: '↵' Open, '⌘↵' New tab, 'Tab' Actions. Space-separated keys ('↑ ↓') draw one keycap
 * each.
 */
export interface PaletteHint {
  keys: string;
  label: string;
  testid: string;
}

/** Where the palette acts, shown as the environment pill beside the input. */
export interface PaletteScope {
  tag: EnvironmentTag;
  label: string;
}

/** The frame's pointer guard for its options (useActiveOptionInView): a mousemove under a still pointer is ignored. */
export const PALETTE_POINTER: InjectionKey<(event: MouseEvent) => boolean> = Symbol('suite.palette.pointer');
