<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// Which of the environment's Servers a tab reads (the Logs and Environment tabs, review of #412): shown only with
// several, the migrate one named as such. The tab holds the choice (useServerChoice); `tab` names its id and test id.
defineProps<{ servers: DeployTarget['servers']; tab: 'logs' | 'env' }>();
const serverId = defineModel<string | null>({ required: true });
const { t } = useI18n();
</script>

<template>
  <div v-if="servers.length > 1" class="flex items-center gap-2">
    <CommonLabel :for="`deploy-${tab}-server`" class="text-text-2 text-xs font-medium">{{
      t('deploy.env.server')
    }}</CommonLabel>
    <CommonNativeSelect
      :id="`deploy-${tab}-server`"
      v-model="serverId"
      class="h-8 text-xs"
      :data-testid="`deploy.${tab}.server`"
    >
      <CommonNativeSelectOption v-for="server in servers" :key="server.id" :value="server.id">{{
        server.migrate ? t('deploy.env.serverMigrates', { name: server.name }) : server.name
      }}</CommonNativeSelectOption>
    </CommonNativeSelect>
  </div>
</template>
