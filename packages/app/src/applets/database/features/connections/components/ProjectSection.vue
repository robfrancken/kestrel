<script setup lang="ts">
import type { ResolvedEnvironment } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { Link } from '@lucide/vue';
import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { homeAge, useNow } from '#app/shell/components/home/age';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { useCore, useShell } from '#app/shell/use-shell';
import EngineBadge from './EngineBadge.vue';
import StartPanel from './start/StartPanel.vue';
import { LINK, PANEL_ROW } from './start/styles';

// This project (suite integration §5.2), a panel in the start page's side column: with `labs.projects` on and a Project
// active in this window, the connections linked to its active environment, each with when it was last opened. The list
// beside it still shows every connection. Core data only: the Project comes from projects.resolve, not from the
// projects feature.
const emit = defineEmits<{ open: [connectionId: string] }>();
const ctx = useShell();
const core = useCore();
const { t } = useI18n();
const settings = useSettingsStore();
const workspace = useWorkspaceStore();
const connections = useConnectionsStore();
const resolved = shallowRef<ResolvedEnvironment | null>(null);
const now = useNow();
const revision = shallowRef(0);

const active = computed(() => (settings.settings['labs.projects'] ? workspace.activeProject : null));
onScopeDispose(core.on('projects.changed', () => revision.value++));

watch(
  () => [JSON.stringify(active.value), revision.value] as const,
  async () => {
    const ref = active.value;
    if (!ref) {
      resolved.value = null;
      return;
    }
    try {
      const result = await core.projects.resolve({
        projectId: ref.projectId,
        environmentKey: ref.environmentKey,
      });
      if (JSON.stringify(active.value) === JSON.stringify(ref)) resolved.value = result;
    } catch {
      resolved.value = null;
    }
  },
  { immediate: true },
);

const linked = computed(() =>
  (resolved.value?.links ?? [])
    .filter((link) => link.applet === 'database' && link.kind === 'connection')
    .flatMap((link) => connections.byId(link.targetId) ?? []),
);
const linkConnection = (): void => void ctx.commands.execute('projects.showOverview').catch(() => undefined);
const opened = (iso: string | null): string =>
  iso
    ? homeAge(iso, now.value, 'short', {
        now: t('shell.home.age.now'),
        yesterday: t('shell.home.age.yesterday'),
      })
    : t('connections.tree.neverUsed');
</script>

<template>
  <StartPanel
    v-if="active && resolved"
    :title="t('connections.welcome.project.title')"
    data-testid="connections.project"
  >
    <template #aside>
      <span class="text-text-3 min-w-0 truncate text-xs">{{ resolved.project.name }}</span>
      <span class="flex-1" />
      <span class="flex" data-testid="connections.project.title">
        <EnvironmentBadge :environment="resolved.environment.tag" :label="resolved.environment.name" />
      </span>
    </template>
    <p
      v-if="linked.length === 0"
      class="text-text-3 m-0 px-3.5 pb-3 text-xs"
      data-testid="connections.project.empty"
    >
      {{ t('connections.welcome.project.empty', { environment: resolved.environment.name }) }}
    </p>
    <div v-for="connection in linked" :key="connection.id" :class="PANEL_ROW">
      <EngineBadge :engine="connection.engine" />
      <CommonButton
        variant="ghost"
        class="text-text h-10 min-w-0 flex-1 justify-start px-0 font-medium hover:bg-transparent dark:hover:bg-transparent"
        :data-testid="`connections.project.${connection.id}`"
        @click="emit('open', connection.id)"
      >
        <span class="truncate">{{ connection.name }}</span>
      </CommonButton>
      <span class="text-text-3 text-xs tabular-nums">{{ opened(connection.lastUsedAt) }}</span>
    </div>
    <template v-if="ctx.commands.exists('projects.showOverview')" #footer>
      <CommonButton
        variant="ghost"
        :class="LINK"
        data-testid="connections.project.link"
        @click="linkConnection"
      >
        <Link class="size-[13px]" />{{ t('connections.welcome.project.link') }}
      </CommonButton>
    </template>
  </StartPanel>
</template>
