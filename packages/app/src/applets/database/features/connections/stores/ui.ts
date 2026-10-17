import type { ConnectionDraft, ConnectionState, SuiteError, SecretKey } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// What the feature's overlay shows (components/ConnectionsOverlay.vue): the connection form and the known-hosts
// manager. Prompts have their own store (composables/prompts.ts). Also whether Home's Databases section shows them all.

/** How many connections Home's Databases section shows before "Show all". */
export const HOME_DATABASES = 12;

export interface FormRequest {
  /** null = a new connection. */
  connectionId: string | null;
  groupId?: string | null;
  /** Prefilled values for a new connection (quick connect). Never secrets: those go through `openForm`'s handoff. */
  initial?: Omit<Partial<ConnectionDraft>, 'secrets'>;
  warnings?: string[];
  /** Quick connect: the form's main action connects (after saving nothing) instead of saving. */
  quickConnect?: boolean;
}

/** A connection being opened in this window, or the error that stopped it. */
export interface OpeningState {
  connectionId: string;
  /** This open's own number (composables/open.ts): a cancelled or older attempt never touches a newer one's dialog. */
  attempt: number;
  name: string;
  state: ConnectionState;
  detail: string | null;
  error: SuiteError | null;
  /**
   * Opened by the app on its own (a window restored with its connection), not by the user: its dialogs wait while
   * another feature's dialog is open, so it never takes focus from what the user is doing.
   */
  background?: boolean;
}

export const useConnectionsUiStore = defineStore('connections.ui', () => {
  const form = shallowRef<FormRequest | null>(null);
  const knownHosts = shallowRef(false);
  const opening = shallowRef<OpeningState | null>(null);
  /** Home's Databases section shows every connection, not the first HOME_DATABASES. */
  const showAllOnHome = shallowRef(false);

  // Secrets handed to the next form (quick connect's password). A plain closure variable, not store state, read once.
  let handoff: Partial<Record<SecretKey, string>> | undefined;

  const openForm = (request: FormRequest, secrets?: Partial<Record<SecretKey, string>>): void => {
    handoff = secrets;
    form.value = request;
  };
  const takeSecrets = (): Partial<Record<SecretKey, string>> | undefined => {
    const secrets = handoff;
    handoff = undefined;
    return secrets;
  };
  const closeForm = (): void => {
    form.value = null;
  };

  return { form, knownHosts, opening, showAllOnHome, openForm, closeForm, takeSecrets };
});
