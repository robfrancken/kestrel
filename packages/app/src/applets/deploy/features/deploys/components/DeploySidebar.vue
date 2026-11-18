<script setup lang="ts">
import type { Server } from '@suite/contracts';
import { Plus, Server as ServerIcon } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, onBeforeUnmount, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { inProjectScope, useProjectScope } from '#app/shared/composables/project-scope';
import { projectsOf, useProjectTargets } from '#app/shared/composables/project-targets';
import { useShell } from '#app/shell/use-shell';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import TargetItem from './TargetItem.vue';

// The list of environments (deploy applet design §4.1; UI design pass v2, boards OrbEnv and OrbServer):
// "Environments", one row per environment with a Failed badge or a dot; then "Servers", by name (the name and its SSH
// address as the tooltip), each opening its Server page (deploy.openServer); and at the foot "Add a server", which opens Settings
// at Servers, where they're added. A Project is a workspace (UI design pass principle 9, UI-19): the Servers are the window's Project's,
// or under No project those in no Project (Settings → Servers lists every one). Saved Servers aren't secret: the list
// has no password or passphrase.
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
const addServer = (): void =>
  void ctx.commands.execute('settings.open', { section: 'servers' }).catch(() => undefined);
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
    <div class="flex min-h-0 flex-1 flex-col overflow-auto px-2 pb-4">
      <section
        v-if="store.projectId !== null"
        :aria-label="store.project?.name ?? t('deploy.sidebar.thisProject')"
        data-testid="deploy.sidebar.section.project"
      >
        <!-- One column the sidebar's width (the hunt of 2026-11-19): a long name truncates instead of widening it. -->
        <ul class="grid grid-cols-1 gap-0.5">
          <TargetItem
            v-for="target in store.targets"
            :key="target.environmentKey"
            :target="target"
            :active="ui.runId === null && ui.server === null && target.environmentKey === ui.shownKey"
          />
        </ul>
      </section>
      <p
        v-if="store.loaded && store.targets.length === 0"
        class="text-text-3 px-2.5 py-1 text-xs"
        data-testid="deploy.sidebar.empty"
      >
        {{ t('deploy.sidebar.empty') }}
      </p>
      <section v-if="servers.length > 0" class="pt-6" data-testid="deploy.sidebar.section.servers">
        <h3 class="text-text-3 px-2.5 pb-1 text-xs font-medium">{{ t('deploy.sidebar.servers') }}</h3>
        <ul class="grid grid-cols-1 gap-0.5">
          <li v-for="server in servers" :key="server.id" class="relative">
            <button
              type="button"
              class="focus-visible:ring-ring flex h-[34px] w-full items-center gap-[9px] rounded-[9px] px-2.5 text-left text-sm outline-none focus-visible:ring-2"
              :class="
                ui.server?.serverId === server.id
                  ? 'bg-surface-1 text-text font-medium shadow-[0_0_0_1px_var(--color-line),0_1px_2px_var(--color-line)]'
                  : 'text-text-2 hover:bg-surface-3 hover:text-text'
              "
              :title="
                t('deploy.sidebar.serverTip', { name: server.name, login: `${server.user}@${server.host}` })
              "
              :aria-current="ui.server?.serverId === server.id ? 'true' : undefined"
              :data-testid="`deploy.sidebar.server.${server.id}`"
              @click="openServer(server.id)"
            >
              <ServerIcon class="text-text-3 size-[15px] shrink-0" aria-hidden="true" />
              <span class="min-w-0 flex-1 truncate">{{ server.name }}</span>
            </button>
          </li>
        </ul>
      </section>
      <CommonButton
        v-if="ctx.commands.exists('settings.open')"
        variant="outline"
        size="sm"
        class="mt-auto w-full"
        data-testid="deploy.sidebar.addServer"
        @click="addServer"
      >
        <Plus class="size-3.5" aria-hidden="true" />
        {{ t('deploy.sidebar.addServer') }}
      </CommonButton>
    </div>
  </aside>
</template>
