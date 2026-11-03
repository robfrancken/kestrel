<script setup lang="ts">
import type { Server } from '@suite/contracts';
import { Server as ServerIcon } from '@lucide/vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import HomeCard from '#app/shell/components/home/HomeCard.vue';
import HomeCards from '#app/shell/components/home/HomeCards.vue';
import { useShell } from '#app/shell/use-shell';
import { serverAddress } from '#app/features/projects/composables/servers';
import { useServersStore } from '#app/features/projects/stores/servers';
import { useProjectsUiStore } from '#app/features/projects/stores/ui';

// Home's Servers section (home design §3 item 3, approved canvas): a compact card per saved Server with its address and
// environment. A card opens Settings → Servers with that Server's form.
defineProps<{ navigateAway: () => void }>();
const { t } = useI18n();
const ctx = useShell();
const servers = useServersStore();
const ui = useProjectsUiStore();

async function open(server: Server): Promise<void> {
  await ctx.commands.execute('settings.open', { section: 'servers' }).catch(() => undefined);
  ui.serverForm = { serverId: server.id, linkTo: null };
}
</script>

<template>
  <HomeCards>
    <HomeCard
      v-for="server in servers.servers"
      :key="server.id"
      :testid="`home.card.server.${server.id}`"
      layout="row"
      :title="t('projects.home.servers.editTip', { name: server.name })"
      @click="open(server)"
    >
      <span
        class="border-line bg-surface-3 text-text-2 flex size-[30px] shrink-0 items-center justify-center rounded-sm border"
        aria-hidden="true"
        ><ServerIcon class="size-3.5"
      /></span>
      <span class="flex min-w-0 flex-1 flex-col gap-px">
        <span class="truncate font-medium" :title="server.name" translate="no">{{ server.name }}</span>
        <span
          class="text-text-3 truncate font-mono text-[calc(var(--suite-ui-font-size)*11.5/13)]"
          :title="serverAddress(server)"
          translate="no"
          >{{ serverAddress(server) }}</span
        >
      </span>
      <EnvironmentBadge :environment="server.environment" :color="server.color" />
    </HomeCard>
  </HomeCards>
</template>
