<script setup lang="ts">
import type { ConnectionConfig } from '@suite/contracts';
import { CommonMetaLine } from '@suite/ui-kit';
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

// A connection's card in the start page's grid (UI-21, board NebList): the name and the environment badge (dotted in
// its environment's colour, or below staging the connection's own, as the environment pill does), then one quiet line
// of facts: the engine, where it points (the file or the address, else the SSH hop it goes through), SSH and
// read-only, and when it was last opened under it. Words only: no icon tile, chips, divider or clock (UI design pass
// "Icon tiles", calm-UI pass 2026-12-30). Where it points in full is part of its accessible name and its tooltip. `ids`
// are the parts the card's treeitem is named by (1.0 audit SR-1).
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
/** Where it points, as the card shows it. */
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
    <!-- A long name truncates: its own title holds the whole of it, over the column's address (the hunt of
         2026-11-18). -->
    <span class="flex min-w-0 flex-1" :title="where">
      <span
        :id="ids.name"
        class="text-text cursor-pointer truncate font-semibold hover:underline"
        translate="no"
        :title="connection.name"
        :data-testid="`connections.tree.name.${connection.id}`"
        @click="emit('open')"
        >{{ connection.name }}</span
      >
    </span>
    <span :id="ids.environment" class="contents">
      <EnvironmentBadge :environment="connection.environment" :color="connection.color" />
    </span>
  </div>
  <!-- One line of words; the treeitem's name reads the engine, then SSH and read-only from the hidden copy under it.
       Where it points is in the name already (the hidden target below), so its part here is for the eye only: a long
       one ends in an ellipsis, its title holding the whole of it. -->
  <CommonMetaLine class="mt-1 text-xs" :data-testid="`connections.tree.chips.${connection.id}`">
    <span :id="ids.about" class="min-h-lh" :data-testid="`connections.tree.about.${connection.id}`"
      ><span translate="no" data-testid="connections.tree.engine">{{ engineName }}</span></span
    >
    <span
      class="flex max-w-full min-w-0"
      translate="no"
      aria-hidden="true"
      :title="chip"
      :data-testid="`connections.tree.chip.${connection.id}`"
      ><span class="truncate">{{ chip }}</span></span
    >
    <span v-if="ssh" aria-hidden="true" data-testid="connections.tree.ssh">{{
      t('connections.tree.ssh')
    }}</span>
    <span v-if="readOnly" aria-hidden="true" data-testid="connections.tree.safety">{{
      t('connections.tree.readOnly')
    }}</span>
  </CommonMetaLine>
  <span :id="ids.chips" class="sr-only"
    ><template v-if="ssh">{{ t('connections.tree.ssh') }} </template
    ><template v-if="readOnly">{{ t('connections.tree.readOnly') }}</template></span
  >
  <span :id="ids.target" class="sr-only" translate="no" data-testid="connections.tree.target">{{
    where
  }}</span>
  <!-- In the system's regional format (WP 5.22 Q5), as Home's ages are. The card's ··· button sits at this line's
       right. -->
  <span class="text-text-3 mt-2.5 flex items-center text-xs">
    <time
      class="tabular-nums"
      :datetime="connection.lastUsedAt ?? undefined"
      :title="connection.lastUsedAt ?? undefined"
      data-testid="connections.tree.lastUsed"
      >{{ lastUsed }}</time
    >
  </span>
</template>
