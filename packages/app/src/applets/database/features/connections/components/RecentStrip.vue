<script setup lang="ts">
import type { ConnectionConfig } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ConnectionColorDot from '#app/shared/components/ConnectionColorDot.vue';
import EngineIcon from '#app/shared/components/EngineIcon.vue';

// The most recently used connections, newest first (WP 1.11 scope item 1).
const props = defineProps<{ connections: readonly ConnectionConfig[] }>();
const emit = defineEmits<{ open: [connectionId: string] }>();
const { t } = useI18n();

const RECENT = 5;
const recent = computed(() =>
  props.connections
    .filter((c) => c.lastUsedAt !== null)
    .sort((a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? ''))
    .slice(0, RECENT),
);
</script>

<template>
  <section v-if="recent.length > 0" class="grid gap-1.5" data-testid="connections.recent">
    <h2 class="text-text-3 text-caption font-semibold tracking-[0.06em] uppercase">
      {{ t('connections.recent.title') }}
    </h2>
    <div class="flex flex-wrap gap-2">
      <CommonButton
        v-for="connection in recent"
        :key="connection.id"
        variant="outline"
        :data-testid="`connections.recent.${connection.id}`"
        @click="emit('open', connection.id)"
      >
        <EngineIcon :engine="connection.engine" :size="14" />
        <ConnectionColorDot :color="connection.color" :environment="connection.environment" />
        {{ connection.name }}
      </CommonButton>
    </div>
  </section>
</template>
