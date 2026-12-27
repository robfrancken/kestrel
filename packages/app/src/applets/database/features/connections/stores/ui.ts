import type {
  ConnectionDraft,
  ConnectionFromEnv,
  ConnectionLink,
  ConnectionState,
  SuiteError,
  SecretKey,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { EnvSource } from '../composables/env-fill';

// The connection form, a page of the start page (UI-4a, board NebAdd), and what the feature's overlay shows
// (components/ConnectionsOverlay.vue): the known-hosts manager. Prompts have their own store (composables/prompts.ts).

export interface FormRequest {
  /** null = a new connection. */
  connectionId: string | null;
  groupId?: string | null;
  /** Prefilled values for a new connection (quick connect). Never secrets: those go through `openForm`'s handoff. */
  initial?: Omit<Partial<ConnectionDraft>, 'secrets'>;
  /** `initial` is a connection URL's: the form shows what it filled, under "More" too (hunt 5, design call 10). */
  fromUrl?: boolean;
  warnings?: string[];
  /**
   * B7: filled from a site's `.env` (connections.fromEnv), or a Project's root `.env` (2.84.0): the notes on fields left
   * blank, the environment it joins, and where its password is, which stays in the core.
   */
  fromEnv?: { source: EnvSource; siteName: string; form: Omit<ConnectionFromEnv, 'draft'> };
  /**
   * 2.84.0: filled from a connection an agent proposed over MCP (composables/proposals.ts): who proposed it, whether
   * the core holds a password for it, and the Project environment the new connection joins once saved.
   */
  fromProposal?: { proposalId: string; client: string; hasPassword: boolean; link: ConnectionLink | null };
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

  // Secrets handed to the next form (quick connect's password). A plain closure variable, not store state, read once.
  let handoff: Partial<Record<SecretKey, string>> | undefined;
  /** The connection the window showed when the form opened in front of it: closing the form shows it again. */
  const returnTo = shallowRef<string | null>(null);

  /**
   * Shows the form. It is a page of the start page, so it comes in front of Home and of the window's connection, which
   * stays open behind it.
   */
  const openForm = (request: FormRequest, secrets?: Partial<Record<SecretKey, string>>): void => {
    handoff = secrets;
    const workspace = useWorkspaceStore();
    if (form.value === null) returnTo.value = workspace.activeConnectionId;
    workspace.setActiveConnection(null);
    workspace.home = false;
    form.value = request;
  };
  const takeSecrets = (): Partial<Record<SecretKey, string>> | undefined => {
    const secrets = handoff;
    handoff = undefined;
    return secrets;
  };
  /** Closes the form; with `restore`, the window shows the connection it showed before, if it is still open. */
  const closeForm = (restore = true): void => {
    form.value = null;
    const back = returnTo.value;
    returnTo.value = null;
    if (restore && back !== null && useConnectionsStore().infos[back] !== undefined)
      useWorkspaceStore().setActiveConnection(back);
  };

  return { form, returnTo, knownHosts, opening, openForm, closeForm, takeSecrets };
});
