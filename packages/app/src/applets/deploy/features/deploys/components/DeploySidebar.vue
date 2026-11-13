<script setup lang="ts">
import type { Server } from '@suite/contracts';
import { computed, onBeforeUnmount, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { inProjectScope, useProjectScope } from '#app/shared/composables/project-scope';
import { projectsOf, useProjectTargets } from '#app/shared/composables/project-targets';
import { useShell } from '#app/shell/use-shell';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import TargetItem from './TargetItem.vue';

// The list of environments (deploy applet design §4.1; UI design pass, board OrbEnv): "Environments", one row per
// environment with its last run and its linked Server and path; then, at the foot, "Servers", by name with its SSH
// address, each opening its Server page (deploy.openServer). A Project is a workspace (UI design pass principle 9,
// UI-19): the Servers are the window's Project's, or under No project those in no Project (Settings → Servers lists
// every one). Saved Servers aren't secret: the list has no password or passphrase.
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();
const ui = useDeployUiStore();

const saved = shallowRef<Server[]>([]);
async function loadServers(): Promise<void> {
  const list = await ctx.core.servers.list().catch(() => null);
  if (list) saved.value = [...list].sort((a, b) => a.name.localeCompare(b.name));
}
void loadServers();
const scope = useProjectScope();
const linked = useProjectTargets(ctx.core, 'shared', 'server');
const servers = computed(() =>
  saved.value.filter((server) => inProjectScope(scope.value, projectsOf(linked.value, server.id))),
);
onBeforeUnmount(ctx.core.on('servers.changed', () => void loadServers()));

const openServer = (serverId: string): void =>
  void ctx.commands.execute('deploy.openServer', { payload: { serverId } }).catch(() => undefined);
</script>

<template>
  <aside
    class="flex h-full min-h-0 flex-col"
    :aria-label="t('deploy.sidebar.label')"
    data-testid="deploy.sidebar"
  >
    <div class="flex shrink-0 items-center px-4 pt-5 pb-2.5">
      <h2 class="text-text truncate text-sm font-semibold" data-testid="deploy.sidebar.project">
        {{ t('deploy.sidebar.title') }}
      </h2>
    </div>
    <div class="flex min-h-0 flex-1 flex-col overflow-auto px-2 pb-3">
      <section
        v-if="store.projectId !== null"
        :aria-label="store.project?.name ?? t('deploy.sidebar.thisProject')"
        data-testid="deploy.sidebar.section.project"
      >
        <ul class="grid gap-0.5">
          <TargetItem
            v-for="target in store.targets"
            :key="target.environmentKey"
            :target="target"
            :active="ui.runId === null && ui.server === null && target.environmentKey === ui.shownKey"
          />
        </ul>
      </section>
      <section v-if="servers.length > 0" class="mt-auto pt-6" data-testid="deploy.sidebar.section.servers">
        <h3 class="text-text-3 px-2 pb-1 text-xs font-medium">{{ t('deploy.sidebar.servers') }}</h3>
        <ul>
          <li v-for="server in servers" :key="server.id" class="relative">
            <button
              type="button"
              class="focus-visible:ring-ring grid w-full gap-0.5 rounded-[var(--suite-radius-control)] px-2 py-1.5 text-left text-xs outline-none focus-visible:ring-2"
              :class="
                ui.server?.serverId === server.id
                  ? 'bg-surface-3 text-text'
                  : 'text-text-2 hover:bg-surface-3 hover:text-text'
              "
              :aria-current="ui.server?.serverId === server.id ? 'true' : undefined"
              :data-testid="`deploy.sidebar.server.${server.id}`"
              @click="openServer(server.id)"
            >
              <span class="truncate font-medium">{{ server.name }}</span>
              <span
                class="truncate font-mono text-[11px]"
                :class="ui.server?.serverId === server.id ? 'text-text-2' : 'text-text-3'"
                >{{ `${server.user}@${server.host}` }}</span
              >
            </button>
          </li>
        </ul>
      </section>
    </div>
  </aside>
</template>
