<script setup lang="ts">
import type { ConnectionConfig } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { isLoud } from '#app/shell/cue';
import { homeAge } from '#app/shell/components/home/age';
import { useSettingsStore } from '#app/shell/stores/settings';
import { effectiveSafety, whereOf } from '#app/applets/database/features/connections/composables/format';

// A connection row's cells in the start page's list (UI-4a, board NebList): a dot in its environment's colour (below
// staging, the connection's own when it has one, as the environment pill does), the name over one line of what it is in words ("PostgreSQL · Production · through SSH · read-only"), and when
// it was last opened. Where it points is part of its accessible name and its tooltip. `ids` are the parts the row's
// treeitem is named by (1.0 audit SR-1).
const props = defineProps<{
  connection: ConnectionConfig;
  /** The engine's display name ("PostgreSQL"), or its id until drivers.list answers. */
  engineName: string;
  now: Date;
  /** Steps a connection in a nested group in, under its group's name. */
  indent: string;
  ids: { name: string; about: string; target: string };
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
const ssh = computed(
  () => (props.connection.ssh?.hops.length ?? 0) > 0 || Boolean(props.connection.sshServerId),
);
const dot = computed(() => {
  const { environment, color } = props.connection;
  return isLoud(environment) || color === null ? `var(--env-${environment})` : color;
});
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
  <span
    class="size-2 shrink-0 rounded-full"
    :style="{ background: dot, marginLeft: indent }"
    aria-hidden="true"
    data-testid="connections.tree.dot"
  />
  <span class="flex min-w-0 flex-1 flex-col" :title="where">
    <span
      :id="ids.name"
      class="text-text cursor-pointer truncate font-medium hover:underline"
      translate="no"
      :data-testid="`connections.tree.name.${connection.id}`"
      @click="emit('open')"
      >{{ connection.name }}</span
    >
    <span
      :id="ids.about"
      class="text-text-3 truncate text-xs"
      :data-testid="`connections.tree.about.${connection.id}`"
      ><span translate="no" data-testid="connections.tree.engine">{{ engineName }}</span
      >{{ t('connections.tree.separator') }}{{ t(`shell.environment.${connection.environment}`)
      }}<span v-if="ssh" data-testid="connections.tree.ssh"
        >{{ t('connections.tree.separator') }}{{ t('connections.tree.ssh') }}</span
      ><span v-if="readOnly" data-testid="connections.tree.safety"
        >{{ t('connections.tree.separator') }}{{ t('connections.tree.readOnly') }}</span
      ></span
    >
    <span :id="ids.target" class="sr-only" translate="no" data-testid="connections.tree.target">{{
      where
    }}</span>
  </span>
  <!-- In the system's regional format (WP 5.22 Q5), as Home's ages are. -->
  <time
    class="text-text-3 shrink-0 text-xs tabular-nums"
    :datetime="connection.lastUsedAt ?? undefined"
    :title="connection.lastUsedAt ?? undefined"
    data-testid="connections.tree.lastUsed"
    >{{ lastUsed }}</time
  >
</template>
