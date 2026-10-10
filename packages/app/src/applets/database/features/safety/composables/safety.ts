import type { ConnectionConfig, ConnectionDraft, SafeModeLevel } from '@suite/contracts';
import { shallowRef, watch } from 'vue';

import { useConnectionsStore } from '../../../../../shell/stores/connections';
import { useSettingsStore } from '../../../../../shell/stores/settings';
import type { FeatureContext } from '../../../../../shell/types';
import type { ConfirmQueue, LowerLevelRequest } from './confirm-queue';
import { effectiveLevel, isLowering } from './levels';

// Changing a connection's safe-mode level (WP 2.6 item 2) and keeping the shell's ConnectionInfo.safety current, so
// the `safety.level` context key every feature reads stays true (spec 02 §9.2).

/** Whether the status item's menu is open; the palette command without a level opens it. */
export const statusMenuOpen = shallowRef(false);

export interface SafetyController {
  /** Saves the level on the connection (default: the active one); false if the user cancelled. */
  changeLevel(level: SafeModeLevel | 'default', connectionId?: string): Promise<boolean>;
  dispose(): void;
}

/** Fields the core owns: never part of a draft. */
const SERVER_FIELDS = ['storedSecrets', 'createdAt', 'updatedAt', 'lastUsedAt'] as const;

function draftOf(config: ConnectionConfig): ConnectionDraft {
  const draft: Partial<ConnectionConfig> = { ...config };
  for (const field of SERVER_FIELDS) delete draft[field];
  return draft as ConnectionDraft;
}

export function createSafetyController(
  ctx: FeatureContext,
  lowerQueue: ConfirmQueue<LowerLevelRequest>,
): SafetyController {
  const connections = useConnectionsStore();
  const settings = useSettingsStore();

  /** Re-reads the effective level of an open connection into the store. */
  async function refreshLevel(connectionId: string): Promise<void> {
    if (!connections.infos[connectionId]) return;
    const safety = await ctx.core.safety.level({ connectionId });
    const info = connections.infos[connectionId];
    // Only the safety part changes, so the connection state stays as it is (opened() would mark it ready).
    if (info) connections.infos = { ...connections.infos, [connectionId]: { ...info, safety } };
  }

  async function changeLevel(level: SafeModeLevel | 'default', connectionId?: string): Promise<boolean> {
    const id = connectionId ?? ctx.context.get('connection.id');
    const config = connections.byId(id);
    if (!config) return false;
    const defaults = settings.settings['safety.defaultLevels'];
    const from =
      connections.infos[config.id]?.safety.level ??
      effectiveLevel(config.safeMode, config.environment, defaults);
    const to = effectiveLevel(level, config.environment, defaults);
    if (config.environment === 'production' && isLowering(from, to)) {
      const ok = await lowerQueue.push({
        connectionName: config.name,
        environment: config.environment,
        from,
        to,
        requireTypedName: to === 'off' && settings.settings['safety.typedConfirmationForProduction'],
      });
      if (!ok) return false;
    }
    const saved = await ctx.core.connections.save({ draft: { ...draftOf(config), safeMode: level } });
    connections.upsert(saved);
    await refreshLevel(saved.id);
    return true;
  }

  // Connections on "default" follow `safety.defaultLevels` (acceptance criterion 5).
  const stop = watch(
    () => settings.settings['safety.defaultLevels'],
    () => {
      for (const id of Object.keys(connections.infos))
        if (connections.byId(id)?.safeMode === 'default') void refreshLevel(id).catch(() => undefined);
    },
  );

  return { changeLevel, dispose: stop };
}
