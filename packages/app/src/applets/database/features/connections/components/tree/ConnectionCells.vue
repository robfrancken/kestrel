<script setup lang="ts">
import type { ConnectionConfig } from '@suite/contracts';
import { CommonChip } from '@suite/ui-kit';
import { Clock } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { homeAge } from '#app/shell/components/home/age';
import { useSettingsStore } from '#app/shell/stores/settings';
import {
  effectiveSafety,
  sshHopOf,
  whereOf,
} from '#app/applets/database/features/connections/composables/format';

// A connection's card in the start page's grid (UI-21, board NebList): the name over the engine (no icon tile: the
// words say what it is, UI design pass "Icon tiles"), the environment badge (dotted in its environment's colour, or
// below staging the connection's own, as the environment pill does), chips for where it points (the file or the address, else the SSH hop it goes through),
// SSH and read-only, and when it was last opened on a footer line. Where it points in full is part of its accessible
// name and its tooltip. `ids` are the parts the card's treeitem is named by (1.0 audit SR-1).
const props = defineProps<{
  connection: ConnectionConfig;
  /** The engine's display name ("PostgreSQL"), or its id until drivers.list answers. */
  engineName: string;
  now: Date;
  ids: { name: string; about: string; environment: string; chips: string; target: string };
}>();
const emit = defineEmits<{ open: [] }>();
const { t } = useI18n();
const settings = useSettingsStore();

const where = computed(() =>
  whereOf(props.connection, (address, host) => t('connections.home.via', { address, host })),
);
const readOnly = computed(
  () => effectiveSafety(props.connection, settings.settings['safety.defaultLevels']) === 'readOnly',
);
const hop = computed(() => sshHopOf(props.connection));
const chip = computed(() => (hop.value ? t('connections.tree.through', { host: hop.value }) : where.value));
const ssh = computed(() => hop.value !== undefined || Boolean(props.connection.sshServerId));
const lastUsed = computed(() =>
  props.connection.lastUsedAt
    ? t('connections.tree.opened', {
        age: homeAge(props.connection.lastUsedAt, props.now, 'long', {
          now: t('shell.home.age.inSentence.now'),
          yesterday: t('shell.home.age.inSentence.yesterday'),
        }),
      })
    : t('connections.tree.neverUsed'),
);
</script>

<template>
  <div class="flex min-w-0 items-center gap-3">
    <span class="flex min-w-0 flex-1 flex-col" :title="where">
      <!-- A long name truncates: its own title holds the whole of it, over the column's address (the hunt of
           2026-11-18). -->
      <span
        :id="ids.name"
        class="text-text cursor-pointer truncate font-semibold hover:underline"
        translate="no"
        :title="connection.name"
        :data-testid="`connections.tree.name.${connection.id}`"
        @click="emit('open')"
        >{{ connection.name }}</span
      >
      <span
        :id="ids.about"
        class="text-text-2 min-h-lh truncate text-xs"
        :data-testid="`connections.tree.about.${connection.id}`"
        ><span translate="no" data-testid="connections.tree.engine">{{ engineName }}</span></span
      >
    </span>
    <span :id="ids.environment" class="contents">
      <EnvironmentBadge :environment="connection.environment" :color="connection.color" />
    </span>
  </div>
  <div
    :id="ids.chips"
    class="mt-3 flex min-w-0 flex-wrap gap-1.5"
    :data-testid="`connections.tree.chips.${connection.id}`"
  >
    <!-- Where it points is in the name already (the hidden target below), so its chip is for the eye only. A long one
         ends in an ellipsis, its title holding the whole of it. -->
    <CommonChip
      :mono="!hop"
      translate="no"
      aria-hidden="true"
      :title="chip"
      :data-testid="`connections.tree.chip.${connection.id}`"
      ><span class="truncate">{{ chip }}</span></CommonChip
    >
    <CommonChip v-if="ssh" data-testid="connections.tree.ssh">{{ t('connections.tree.ssh') }}</CommonChip>
    <CommonChip v-if="readOnly" data-testid="connections.tree.safety">{{
      t('connections.tree.readOnly')
    }}</CommonChip>
  </div>
  <span :id="ids.target" class="sr-only" translate="no" data-testid="connections.tree.target">{{
    where
  }}</span>
  <!-- In the system's regional format (WP 5.22 Q5), as Home's ages are. -->
  <span class="border-line-faint text-text-3 mt-3 flex items-center gap-1.5 border-t pt-2.5 text-xs">
    <Clock class="size-3.5 shrink-0" aria-hidden="true" />
    <time
      class="tabular-nums"
      :datetime="connection.lastUsedAt ?? undefined"
      :title="connection.lastUsedAt ?? undefined"
      data-testid="connections.tree.lastUsed"
      >{{ lastUsed }}</time
    >
  </span>
</template>
