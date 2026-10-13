<script setup lang="ts">
import type { ResolvedEnvironment } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { Link } from '@lucide/vue';
import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionColorDot from '../../../../../shared/components/ConnectionColorDot.vue';
import EngineIcon from '../../../../../shared/components/EngineIcon.vue';
import { useConnectionsStore } from '../../../../../shell/stores/connections';
import { useSettingsStore } from '../../../../../shell/stores/settings';
import { useWorkspaceStore } from '../../../../../shell/stores/workspace';
import { useCore, useShell } from '../../../../../shell/use-shell';

// This project (suite integration §5.2): with `labs.projects` on and a Project active in this window, the connections
// linked to its active environment come first. The list below still shows every connection. Core data only: the
// Project comes from projects.resolve, not from the projects feature.
const emit = defineEmits<{ open: [connectionId: string] }>();
const ctx = useShell();
const core = useCore();
const { t } = useI18n();
const settings = useSettingsStore();
const workspace = useWorkspaceStore();
const connections = useConnectionsStore();
const resolved = shallowRef<ResolvedEnvironment | null>(null);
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
</script>

<template>
  <section v-if="active && resolved" class="grid gap-1.5" data-testid="connections.project">
    <h2 class="text-muted-foreground text-xs font-medium" data-testid="connections.project.title">
      {{ t('connections.welcome.project.title', { environment: resolved.environment.name }) }}
    </h2>
    <p
      v-if="linked.length === 0"
      class="text-muted-foreground text-sm"
      data-testid="connections.project.empty"
    >
      {{ t('connections.welcome.project.empty', { environment: resolved.environment.name }) }}
    </p>
    <div class="flex flex-wrap gap-2">
      <CommonButton
        v-for="connection in linked"
        :key="connection.id"
        variant="outline"
        :data-testid="`connections.project.${connection.id}`"
        @click="emit('open', connection.id)"
      >
        <EngineIcon :engine="connection.engine" :size="14" />
        <ConnectionColorDot :color="connection.color" :environment="connection.environment" />
        {{ connection.name }}
      </CommonButton>
      <CommonButton
        v-if="ctx.commands.exists('projects.showOverview')"
        variant="ghost"
        data-testid="connections.project.link"
        @click="linkConnection"
      >
        <Link class="size-3.5" />{{ t('connections.welcome.project.link') }}
      </CommonButton>
    </div>
  </section>
</template>
