<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { RotateCw } from '@lucide/vue';
import { onMounted } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useCore, useShell } from '#app/shell/use-shell';
import { useAgents } from '../composables/agents';
import { useFailedToast } from '../composables/failed';
import ActivityLog from './ActivityLog.vue';
import BridgeStatus from './BridgeStatus.vue';
import ConnectionAccess from './ConnectionAccess.vue';
import LimitField from './LimitField.vue';
import ReadableSources from './ReadableSources.vue';
import SetupSnippets from './SetupSnippets.vue';

// Settings → Agents (WP 5.18 plan §3.8): the bridge's switch and clients, the setup snippets, each connection's
// access, the other readable sources, the token, the limits and the activity. Everything an agent or a store wrote
// (agent, connection and Project names, targets) shows as text only.

const shell = useShell();
const { t } = useI18n();
const agents = useAgents(useCore());
onMounted(() => void agents.load());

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
  <div class="flex flex-col gap-8" data-testid="mcp.section">
    <p class="text-text-2 text-sm" data-testid="mcp.intro">{{ t('mcp.intro') }}</p>
    <ErrorBlock v-if="agents.error.value" :error="agents.error.value" :title="t('mcp.loadFailed')" />

    <template v-if="agents.status.value">
      <BridgeStatus
        :status="agents.status.value"
        @update:enabled="(enabled: boolean) => change(() => agents.setEnabled(enabled))"
      />
      <SetupSnippets :launcher="agents.status.value.launcher" :snippets="agents.snippets.value" />
      <ConnectionAccess :groups="agents.groups.value" :set-access="agents.setAccess" />
      <ReadableSources
        :sources="agents.status.value.sources"
        @update:source="(source, enabled) => change(() => agents.setSource(source, enabled))"
      />
    </template>

    <section class="flex flex-col items-start gap-2" data-testid="mcp.token">
      <h4 class="text-text text-sm font-medium">{{ t('mcp.token.heading') }}</h4>
      <p class="text-text-2 text-sm">{{ t('mcp.token.description') }}</p>
      <CommonButton
        variant="outline"
        :disabled="!agents.status.value?.listening"
        data-testid="mcp.rotate"
        @click="rotate()"
      >
        <RotateCw />{{ t('mcp.token.rotate') }}
      </CommonButton>
    </section>

    <section class="flex flex-col gap-4" data-testid="mcp.limits">
      <h4 class="text-text text-sm font-medium">{{ t('mcp.limits.heading') }}</h4>
      <LimitField setting-key="mcp.maxRows" field="maxRows" :min="1" :max="5000" />
      <LimitField setting-key="mcp.timeoutSeconds" field="timeoutSeconds" :min="1" :max="300" />
      <LimitField setting-key="mcp.writeRowsMax" field="writeRowsMax" :min="1" :max="100000" />
    </section>

    <ActivityLog :activity="agents.activity.value" />
  </div>
</template>
