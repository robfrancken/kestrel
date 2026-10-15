<script setup lang="ts">
import type { Server } from '@suite/contracts';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import HomeCard from '#app/shell/components/home/HomeCard.vue';
import HomeCards from '#app/shell/components/home/HomeCards.vue';
import { useShell } from '#app/shell/use-shell';
import { serverAddress } from '#app/features/projects/composables/servers';
import { useServersStore } from '#app/features/projects/stores/servers';
import { useProjectsUiStore } from '#app/features/projects/stores/ui';

// Home's Servers section (home design §3 item 3): each saved Server with its address and environment. A card opens
// Settings → Servers with that Server's form.
defineProps<{ navigateAway: () => void }>();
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
      @click="open(server)"
    >
      <span class="truncate font-semibold" :title="server.name">{{ server.name }}</span>
      <span class="text-text-2 truncate font-mono text-xs" :title="serverAddress(server)">{{
        serverAddress(server)
      }}</span>
      <span class="flex">
        <EnvironmentBadge :environment="server.environment" :color="server.color" />
      </span>
    </HomeCard>
  </HomeCards>
</template>
