import type { EnvironmentTag } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { ConnectionOption } from '../explain/choose';

// The workbench's dialogs: Configure target… opens for one Project environment; the connection picker (query-lens
// design §4.2) asks which connection a query opens on, and the hand-off waits for the answer.

/** What the connection picker asks: the several linked connections, or saved ones and why. */
export interface ConnectionPickerRequest {
  /** null for the menu of several linked connections. */
  reason: 'engineMismatch' | 'noLinks' | 'noProject' | null;
  options: ConnectionOption[];
  /** Laravel's driver name of the query, for the explanations. */
  driver: string;
  /** The run's environment by name; null outside a Project. */
  environment: string | null;
  /**
   * "Link to <Project> · <environment>", and the environment's tag: ticked by default only for a connection with the
   * same tag. Null when the picker can't link.
   */
  linkTo: { project: string; environment: string; tag: EnvironmentTag } | null;
}

/** The user's choice; `link` asks for the connection to be linked to the run's environment first. */
export type ConnectionPick = { connectionId: string; link: boolean } | null;

export const useWorkbenchUiStore = defineStore('code.ui', () => {
  const targetDialog = shallowRef<{ projectId: string; environmentKey: string } | null>(null);
  const connectionPicker = shallowRef<{
    request: ConnectionPickerRequest;
    resolve(pick: ConnectionPick): void;
  } | null>(null);

  /** Shows the picker; resolves with the choice, or null when it's dismissed. A newer request dismisses an older one. */
  function pickConnection(request: ConnectionPickerRequest): Promise<ConnectionPick> {
    connectionPicker.value?.resolve(null);
    return new Promise((resolve) => {
      connectionPicker.value = {
        request,
        resolve: (pick) => {
          connectionPicker.value = null;
          resolve(pick);
        },
      };
    });
  }

  return { targetDialog, connectionPicker, pickConnection };
});
