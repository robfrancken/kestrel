import { inject, type InjectionKey } from 'vue';

import type { TargetChoice } from '../stores/targets';

// What a scratchpad tab lets the views inside it do (query-lens design §3.1, §5.2, §5.5): move its editor to a line
// (an origin chip, a lint finding), switch it to Dry run and run it (the dry-run hints), and run in it (Apply).

export interface TabActions {
  /** The tab's id, the runs store's key for it. */
  tabId: string;
  /** Moves the editor to a 1-based line of the scratchpad and focuses it. */
  revealLine(line: number): void;
  /** Where the tab's chip points now: a dry-run action on a shown run is offered only while that is where it ran. */
  target(): TargetChoice;
  /** Switches the tab to Dry run where it runs now, and runs it. */
  dryRun(): void;
}

export const TAB_ACTIONS: InjectionKey<TabActions> = Symbol('code.tabActions');

/** The tab's actions; null outside a scratchpad tab. */
export const useTabActions = (): TabActions | null => inject(TAB_ACTIONS, null);
