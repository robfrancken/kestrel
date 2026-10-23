<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvEditor from './EnvEditor.vue';
import RepoKeyPanel from './RepoKeyPanel.vue';

// The Environment tab (deploy applet design §4.1, deploy Phase 2 plan §3.6): the environment's .env keys and its deploy
// key, on each of its Servers. With several Servers, a picker chooses which one, the migrate Server first; each has
// its own .env and key.
const props = defineProps<{ target: DeployTarget }>();
const { t } = useI18n();

const serverId = shallowRef<string | null>(null);
watch(
  () => props.target.servers,
  (servers) => {
    if (!servers.some((server) => server.id === serverId.value)) serverId.value = servers[0]?.id ?? null;
  },
  { immediate: true },
);
const several = computed(() => props.target.servers.length > 1);
</script>

<template>
  <div class="grid max-w-3xl gap-5 px-4 py-3" data-testid="deploy.environment">
    <div v-if="several" class="flex items-center gap-2">
      <CommonLabel for="deploy-env-server" class="text-text-2 text-xs font-medium">{{
        t('deploy.env.server')
      }}</CommonLabel>
      <CommonNativeSelect
        id="deploy-env-server"
        v-model="serverId"
        class="h-8 text-xs"
        data-testid="deploy.env.server"
      >
        <CommonNativeSelectOption v-for="server in target.servers" :key="server.id" :value="server.id">{{
          server.migrate ? t('deploy.env.serverMigrates', { name: server.name }) : server.name
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
    </div>
    <EnvEditor :key="`env-${serverId}`" :target="target" :server-id="serverId" />
    <RepoKeyPanel :key="`key-${serverId}`" :target="target" :server-id="serverId" />
  </div>
</template>
