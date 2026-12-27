import type { ConnectionProposal } from '@suite/contracts';
import { onMounted, onUnmounted, shallowRef, type ShallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { useConnectionsUiStore } from '../stores/ui';
import { whereOf } from './format';

// 2.84.0: connections coding agents proposed over MCP. The core holds each one, its password with it, until the user
// saves or dismisses it, or it expires; it tells every window when the list changes. Review opens the new-connection
// form filled from it, and nothing is saved until Save there (the password stays in the core).

type Core = FeatureContext['core'];

/** The proposals waiting now, newest first, kept current while the component that asked is mounted. */
export function useProposals(core: Core): Readonly<ShallowRef<ConnectionProposal[]>> {
  const proposals = shallowRef<ConnectionProposal[]>([]);
  let alive = true;
  const load = async (): Promise<void> => {
    const listed = await core.connections.proposals.list().catch(() => null);
    if (alive && listed) proposals.value = listed;
  };
  const off = core.on('connections.proposals.changed', () => void load());
  onMounted(() => void load());
  onUnmounted(() => {
    alive = false;
    off();
  });
  return proposals;
}

/** "mysql · root@127.0.0.1:3306/migrationexplorer": the engine and where the proposed database is. */
export function describeProposal({ draft }: ConnectionProposal): string {
  const where = whereOf(draft, (address) => address);
  return `${draft.engine} · ${where}${draft.database ? `/${draft.database}` : ''}`;
}

/** The new-connection form, filled from the proposal; its password, if any, stays in the core. */
export function reviewProposal({ id, client, draft, hasPassword, link }: ConnectionProposal): void {
  useConnectionsUiStore().openForm({
    connectionId: null,
    groupId: null,
    initial: draft,
    fromProposal: { proposalId: id, client, hasPassword, link },
  });
}
