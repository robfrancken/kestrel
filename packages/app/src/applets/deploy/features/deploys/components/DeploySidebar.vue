<script setup lang="ts">
import type { Server } from '@suite/contracts';
import { onBeforeUnmount, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import TargetItem from './TargetItem.vue';

// The sidebar (deploy applet design §4.1): "This project", one row per environment with its linked Server and path and
// its last run; then "Servers", every saved Server by name with its SSH address, each opening its Server page
// (deploy.openServer). Saved Servers aren't secret: the list has no password or passphrase.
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
    <div class="flex h-[40px] shrink-0 items-center pr-1.5 pl-3">
      <h2 class="text-text-3 truncate text-xs font-medium" data-testid="deploy.sidebar.project">
        {{ store.project?.name ?? t('deploy.sidebar.label') }}
      </h2>
    </div>
    <div class="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
      <section data-testid="deploy.sidebar.section.project">
        <h3 class="text-text-3 px-3 pt-1 pb-1 text-xs font-medium">{{ t('deploy.sidebar.thisProject') }}</h3>
        <ul>
          <TargetItem
            v-for="target in store.targets"
            :key="target.environmentKey"
            :target="target"
            :active="ui.runId === null && ui.server === null && target.environmentKey === ui.shownKey"
          />
        </ul>
      </section>
      <section v-if="saved.length > 0" class="pt-3" data-testid="deploy.sidebar.section.servers">
        <h3 class="text-text-3 px-3 pb-1 text-xs font-medium">{{ t('deploy.sidebar.servers') }}</h3>
        <ul>
          <li v-for="server in saved" :key="server.id" class="relative">
            <span
              v-if="ui.server?.serverId === server.id"
              class="bg-selection-bar absolute inset-y-1 left-0 w-[2px] rounded-[2px]"
              aria-hidden="true"
            />
            <button
              type="button"
              class="focus-visible:ring-ring grid w-full gap-0.5 rounded-[var(--suite-radius-control)] py-1.5 pr-2 pl-3 text-left text-xs outline-none focus-visible:ring-2"
              :class="
                ui.server?.serverId === server.id
                  ? 'bg-accent-soft text-text'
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
