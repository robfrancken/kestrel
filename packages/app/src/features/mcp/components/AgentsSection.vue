<script setup lang="ts">
import { CommonButton, CommonCard } from '@suite/ui-kit';
import { RotateCw } from '@lucide/vue';
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import SettingNumberField from '#app/shared/components/SettingNumberField.vue';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useCore, useShell } from '#app/shell/use-shell';
import { useAgents } from '../composables/agents';
import { useFailedToast } from '../composables/failed';
import ActivityLog from './ActivityLog.vue';
import BridgeStatus from './BridgeStatus.vue';
import ConnectionAccess from './ConnectionAccess.vue';
import ReadableSources from './ReadableSources.vue';
import SetupSnippets from './SetupSnippets.vue';

// Settings → Agents (WP 5.18 plan §3.8): the bridge's switch and clients, the setup snippets, each connection's
// access, the other readable sources (the monitor's among them, a setting of this computer), the token, the limits and
// the activity. Everything an agent or a store wrote (agent, connection and Project names, targets) shows as text only.

const shell = useShell();
const { t } = useI18n();
const agents = useAgents(useCore());
const settings = useSettingsStore();
onMounted(() => void agents.load());
/** Rotate token's reason when it's off (UI clarity, pass 2); null while the bridge listens. */
const rotateBlocked = computed((): string | null =>
  agents.status.value?.listening ? null : t('mcp.token.rotateOff'),
);

const LIMITS = [
  { key: 'mcp.maxRows', field: 'maxRows', min: 1, max: 5000 },
  { key: 'mcp.timeoutSeconds', field: 'timeoutSeconds', min: 1, max: 300 },
  { key: 'mcp.writeRowsMax', field: 'writeRowsMax', min: 1, max: 100_000 },
] as const;

const failed = useFailedToast();
/** Runs a change, saying so in a toast when the core refuses it. */
const change = (run: () => Promise<void>): Promise<void> => run().catch(failed);

const rotate = (): Promise<void> =>
  change(async () => {
    await agents.rotateToken();
    shell.toasts.show({ kind: 'success', title: t('mcp.rotated') });
  });
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="mcp.section">
    <ErrorBlock v-if="agents.error.value" :error="agents.error.value" :title="t('mcp.loadFailed')" />

    <template v-if="agents.status.value">
      <BridgeStatus
        :title="t('mcp.intro')"
        :status="agents.status.value"
        @update:enabled="(enabled: boolean) => change(() => agents.setEnabled(enabled))"
      />
      <SetupSnippets :launcher="agents.status.value.launcher" :snippets="agents.snippets.value" />
      <ConnectionAccess :groups="agents.groups.value" :set-access="agents.setAccess" />
      <ReadableSources
        :sources="agents.status.value.sources"
        :monitor="settings.settings['mcp.monitor']"
        @update:source="(source, enabled) => change(() => agents.setSource(source, enabled))"
        @update:monitor="(enabled: boolean) => change(() => settings.set('mcp.monitor', enabled))"
      />
    </template>

    <CommonCard class="items-start gap-2 p-4" data-testid="mcp.token">
      <h4 class="text-text m-0 text-sm font-semibold">
        {{ t('mcp.token.heading') }}
      </h4>
      <p class="text-text-2 text-sm">{{ t('mcp.token.description') }}</p>
      <CommonButton
        variant="outline"
        :disabled-reason="rotateBlocked"
        data-testid="mcp.rotate"
        @click="rotate()"
      >
        <RotateCw />{{ t('mcp.token.rotate') }}
      </CommonButton>
      <p v-if="rotateBlocked" class="text-text-2 text-xs" data-testid="mcp.rotateBlocked">
        {{ rotateBlocked }}
      </p>
    </CommonCard>

    <!-- Spaced as Settings' cards of rows are, so these rows match theirs (the polish pass). -->
    <CommonCard class="gap-0 px-4 py-1" data-testid="mcp.limits">
      <h4 class="text-text m-0 pt-3 pb-1 text-sm font-semibold">
        {{ t('mcp.limits.heading') }}
      </h4>
      <SettingNumberField
        v-for="limit in LIMITS"
        :key="limit.key"
        :setting-key="limit.key"
        :testid="`mcp.limits.${limit.field}`"
        :min="limit.min"
        :max="limit.max"
        :invalid-text="t('mcp.limits.invalid', { min: limit.min, max: limit.max })"
      />
    </CommonCard>

    <ActivityLog :activity="agents.activity.value" />
  </div>
</template>
