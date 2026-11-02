<script setup lang="ts">
import type { ConnectionConfig, SafeModeLevel } from '@suite/contracts';
import { Lock, Route, ShieldCheck } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { homeAge } from '#app/shell/components/home/age';
import { useSettingsStore } from '#app/shell/stores/settings';
import { effectiveSafety, whereOf } from '#app/applets/database/features/connections/composables/format';
import EngineBadge from '../EngineBadge.vue';

// A connection row's cells in the start page's list (approved design): the engine, the name and environment, where it
// points (marked when it goes through SSH or insists on TLS), the safety level it runs at, and when it was last used.
// `ids` are the parts the row's treeitem is named by (1.0 audit SR-1).
const props = defineProps<{
  connection: ConnectionConfig;
  now: Date;
  /** Steps a connection in a nested group in, under its group's chevron. */
  indent: string;
  ids: { name: string; environment: string; target: string };
}>();
const emit = defineEmits<{ open: [] }>();
const { t } = useI18n();
const settings = useSettingsStore();

const TONE: Record<SafeModeLevel, string> = {
  off: 'text-text-3',
  confirmDestructive: 'text-text-2',
  confirmWrites: 'text-text-2',
  confirmAll: 'text-text-2',
  readOnly: 'text-env-testing-text',
};

const where = computed(() =>
  whereOf(props.connection, (address, host) => t('connections.home.via', { address, host })),
);
const safety = computed(() => effectiveSafety(props.connection, settings.settings['safety.defaultLevels']));
const ssh = computed(() => (props.connection.ssh?.hops.length ?? 0) > 0);
/** The TLS the connection insists on, if any: required, or with the certificate verified. */
const tls = computed(() => {
  const { mode } = props.connection.ssl;
  if (mode === 'require') return t('connections.tree.tlsRequired');
  return mode === 'verify-ca' || mode === 'verify-full' ? t('connections.tree.tlsVerified') : null;
});
const lastUsed = computed(() =>
  props.connection.lastUsedAt
    ? homeAge(props.connection.lastUsedAt, props.now, 'short', {
        now: t('shell.home.age.now'),
        yesterday: t('shell.home.age.yesterday'),
      })
    : t('connections.tree.neverUsed'),
);
</script>

<template>
  <span class="flex min-w-0 items-center gap-2" :style="{ paddingLeft: indent }">
    <EngineBadge :engine="connection.engine" data-testid="connections.tree.engine" />
    <span class="ml-1 flex min-w-0 items-center gap-2">
      <span
        :id="ids.name"
        class="text-text cursor-pointer truncate font-medium hover:underline"
        translate="no"
        :data-testid="`connections.tree.name.${connection.id}`"
        @click="emit('open')"
        >{{ connection.name }}</span
      >
      <EnvironmentBadge
        :id="ids.environment"
        :environment="connection.environment"
        :color="connection.color"
      />
    </span>
  </span>
  <span class="text-text-3 flex min-w-0 items-center gap-1.5 text-xs">
    <Route
      v-if="ssh"
      class="size-3 shrink-0"
      role="img"
      :aria-label="t('connections.tree.ssh')"
      data-testid="connections.tree.ssh"
    />
    <Lock
      v-if="tls"
      class="size-3 shrink-0"
      role="img"
      :aria-label="tls"
      data-testid="connections.tree.tls"
    />
    <span
      :id="ids.target"
      class="truncate font-mono text-[calc(var(--suite-ui-font-size)*11.5/13)]"
      :title="where"
      translate="no"
      data-testid="connections.tree.target"
      >{{ where }}</span
    >
  </span>
  <span class="flex min-w-0 items-center gap-1.5 text-xs" :class="TONE[safety]">
    <ShieldCheck class="size-3 shrink-0" aria-hidden="true" />
    <span class="truncate" data-testid="connections.tree.safety">{{
      t(`connections.safety.${safety}`)
    }}</span>
  </span>
  <!-- In the system's regional format (WP 5.22 Q5), as Home's ages are. -->
  <time
    class="text-text-3 text-right text-xs tabular-nums"
    :datetime="connection.lastUsedAt ?? undefined"
    :title="connection.lastUsedAt ?? undefined"
    data-testid="connections.tree.lastUsed"
    >{{ lastUsed }}</time
  >
</template>
