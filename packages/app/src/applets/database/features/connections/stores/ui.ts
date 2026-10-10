import type { ConnectionDraft, ConnectionState, FtError } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// What the feature's overlay shows (components/ConnectionsOverlay.vue): the connection form and the known-hosts
// manager. Prompts have their own store (composables/prompts.ts).

export interface FormRequest {
  /** null = a new connection. */
  connectionId: string | null;
  groupId?: string | null;
  /** Prefilled values for a new connection (quick connect, URL import). Secrets in it are write-only. */
  initial?: Partial<ConnectionDraft>;
  warnings?: string[];
  /** Quick connect: the form's main action connects (after saving nothing) instead of saving. */
  quickConnect?: boolean;
}

/** A connection being opened in this window, or the error that stopped it. */
export interface OpeningState {
  connectionId: string;
  name: string;
  state: ConnectionState;
  detail: string | null;
  error: FtError | null;
}

export const useConnectionsUiStore = defineStore('connections.ui', () => {
  const form = shallowRef<FormRequest | null>(null);
  const knownHosts = shallowRef(false);
  const opening = shallowRef<OpeningState | null>(null);

  const openForm = (request: FormRequest): void => {
    form.value = request;
  };
  const closeForm = (): void => {
    form.value = null;
  };

  return { form, knownHosts, opening, openForm, closeForm };
});
