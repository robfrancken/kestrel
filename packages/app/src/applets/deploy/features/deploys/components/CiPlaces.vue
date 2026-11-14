<script setup lang="ts">
import type { DeployCiStatus } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

import { ciLogin } from '../composables/ci';

// Where push-to-deploy's key is (2.69.0): each Server of the environment, the migrate one first, and each jump host
// login on their routes, with its state. A jump host's line only opens a tunnel to the hosts behind it. Plain rows:
// the name, where the line is, and the state in words.
defineProps<{ status: DeployCiStatus; name: (serverId: string) => string }>();
const { t } = useI18n();
</script>

<template>
  <ul class="grid gap-0.5" :aria-label="t('deploy.ci.places')" data-testid="deploy.ci.places">
    <li
      v-for="server in status.servers"
      :key="server.serverId"
      class="flex min-h-9 items-center gap-3 px-2 py-1"
      :data-testid="`deploy.ci.place.server.${server.serverId}`"
    >
      <span class="grid min-w-0 flex-1">
        <span class="text-text truncate">{{ name(server.serverId) }}</span>
        <span class="text-text-3 truncate text-xs">{{ t('deploy.ci.keyPlace.home') }}</span>
      </span>
      <span class="text-text-2 shrink-0 text-xs" data-testid="deploy.ci.place.state">{{
        t(`deploy.ci.state.${server.state}`)
      }}</span>
    </li>
    <li
      v-for="(jump, i) in status.jumps"
      :key="ciLogin(jump)"
      class="flex min-h-9 items-center gap-3 px-2 py-1"
      :data-testid="`deploy.ci.place.jump.${i}`"
    >
      <span class="grid min-w-0 flex-1">
        <span class="text-text truncate font-mono text-xs">{{ ciLogin(jump) }}</span>
        <span class="text-text-3 truncate text-xs">{{ t('deploy.ci.jumpPlace') }}</span>
      </span>
      <span class="text-text-2 shrink-0 text-xs" data-testid="deploy.ci.place.state">{{
        t(`deploy.ci.state.${jump.state}`)
      }}</span>
    </li>
  </ul>
</template>
