<script setup lang="ts">
import type { ConnectionConfig } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EngineIcon from '#app/shared/components/EngineIcon.vue';
import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import HomeCard from '#app/shell/components/home/HomeCard.vue';
import HomeCards from '#app/shell/components/home/HomeCards.vue';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell } from '#app/shell/use-shell';
import { targetOf } from '../composables/format';

// Home's Databases section (home design §3 item 2): saved connections, recently opened first (newest first), then the
// rest by name; twelve until "Show all". A card opens its connection and, once it is open, leaves Home for it.
const props = defineProps<{ navigateAway: () => void }>();
const ctx = useShell();
const { t } = useI18n();
const store = useConnectionsStore();
const FIRST = 12;
const all = shallowRef(false);

const byRecency = (a: ConnectionConfig, b: ConnectionConfig): number =>
  (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? '') || a.name.localeCompare(b.name);
const sorted = computed(() => [...store.connections].sort(byRecency));
const shown = computed(() => (all.value ? sorted.value : sorted.value.slice(0, FIRST)));

async function open(connectionId: string): Promise<void> {
  // Resolves false after showing why it couldn't open; Home stays then.
  const opened = await ctx.commands.execute('connections.open', { connectionId }).catch(() => false);
  if (opened !== false) props.navigateAway();
}
</script>

<template>
  <div class="grid gap-2.5">
    <HomeCards>
      <HomeCard
        v-for="connection in shown"
        :key="connection.id"
        :testid="`home.card.connection.${connection.id}`"
        @click="open(connection.id)"
      >
        <span class="flex min-w-0 items-center gap-2">
          <EngineIcon :engine="connection.engine" :size="16" />
          <span class="truncate font-semibold" :title="connection.name">{{ connection.name }}</span>
        </span>
        <span class="text-text-2 truncate font-mono text-xs" :title="targetOf(connection)">{{
          targetOf(connection)
        }}</span>
        <span class="flex">
          <EnvironmentBadge :environment="connection.environment" :color="connection.color" />
        </span>
      </HomeCard>
    </HomeCards>
    <CommonButton
      v-if="sorted.length > FIRST"
      variant="ghost"
      size="sm"
      class="justify-self-start"
      data-testid="home.action.databases.showAll"
      @click="all = !all"
    >
      {{ all ? t('connections.home.showFewer') : t('connections.home.showAll', { count: sorted.length }) }}
    </CommonButton>
  </div>
</template>
