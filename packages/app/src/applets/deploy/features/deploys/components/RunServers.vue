<script setup lang="ts">
import type { DeployRun } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { barrierWaitingFor, legTone, shortSha } from '../composables/view';

// A run's Servers (deploy Phase 2 plan §3.7, DEPLOY-15): each Server's leg with its state in words and colour, the
// migrate Server marked, its release and whether it is live; and, at the barrier, which Servers the others wait for
// before anything switches.
const props = defineProps<{ run: Pick<DeployRun, 'servers'> }>();
const { t } = useI18n();
const waitingFor = computed(() => barrierWaitingFor(props.run.servers));
</script>

<template>
  <section class="grid gap-1.5" data-testid="deploy.run.servers">
    <h3 class="text-text-2 text-xs font-medium">{{ t('deploy.run.serversTitle') }}</h3>
    <ul class="grid gap-1">
      <li
        v-for="leg in run.servers"
        :key="leg.serverId ?? leg.serverName"
        class="border-line flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-3 py-1.5 text-xs"
        :data-testid="`deploy.run.server.${leg.serverId ?? leg.serverName}`"
      >
        <span class="text-text font-medium">{{ leg.serverName }}</span>
        <span v-if="leg.migrate" class="text-text-3">{{ t('deploy.run.migrates') }}</span>
        <StatusPill :tone="legTone(leg.state)" :label="t(`deploy.leg.${leg.state}`)" />
        <StatusPill v-if="leg.live" tone="success" :label="t('deploy.run.live')" />
        <span class="text-text-3 ml-auto font-mono">{{
          leg.releaseId ?? (leg.sha === null ? '' : shortSha(leg.sha))
        }}</span>
      </li>
    </ul>
    <p
      v-if="waitingFor.length > 0"
      class="text-text-2 text-xs"
      role="status"
      data-testid="deploy.run.barrier"
    >
      {{ t('deploy.run.barrier', { servers: waitingFor.join(', ') }) }}
    </p>
  </section>
</template>
