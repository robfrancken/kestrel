<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { ArrowLeft, Lock } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonIconTile, CommonPageHeader } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useServerChoice } from '../composables/server-choice';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import EnvEditor from './EnvEditor.vue';
import RepoKeyPanel from './RepoKeyPanel.vue';
import ServerPicker from './ServerPicker.vue';

// The environment's `.env` page (deploy applet design §4.1, deploy Phase 2 plan §3.6; UI design pass, board
// OrbEnvFile, v2), opened from the environment's ··· menu: "← <environment>", ".env on <server>" with "Values never
// shown or kept", then its keys and the deploy key. With several Servers, a picker chooses which one, the migrate Server first; each has its own .env and key.
const props = defineProps<{ target: DeployTarget }>();
const { t } = useI18n();
const store = useTargetsStore();
const ui = useDeployUiStore();
const serverId = useServerChoice(() => props.target);

const envName = computed(
  () => store.environment(props.target.environmentKey)?.name ?? props.target.environmentKey,
);
const server = computed(
  () =>
    props.target.servers.find((each) => each.id === serverId.value)?.name ?? props.target.server?.name ?? '',
);
</script>

<template>
  <div
    class="mx-auto flex w-full max-w-[760px] flex-col gap-7 px-6 pt-10 pb-12 sm:px-10"
    data-testid="deploy.environment"
  >
    <CommonPageHeader
      :title="t('deploy.envPage.title', { server })"
      :menu-label="t('deploy.toolbar.menu', { environment: envName })"
      data-testid="deploy.envPage"
    >
      <template #breadcrumb>
        <CommonButton
          variant="link"
          size="xs"
          class="text-text-2 h-auto gap-1 p-0 text-xs"
          data-testid="deploy.envPage.back"
          @click="ui.tab = 'activity'"
        >
          <ArrowLeft class="size-3.5" aria-hidden="true" />
          <!-- The Project's own name for the environment: data. -->
          <span translate="no">{{ envName }}</span>
        </CommonButton>
      </template>
      <template #lead>
        <CommonIconTile applet="deploy" :size="44"><Lock aria-hidden="true" /></CommonIconTile>
      </template>
      <template #status>
        <CommonBadge tone="neutral" class="mt-0.5" data-testid="deploy.envPage.never">
          {{ t('deploy.envPage.status') }}
        </CommonBadge>
      </template>
    </CommonPageHeader>
    <ServerPicker v-model="serverId" :servers="target.servers" tab="env" />
    <EnvEditor :key="`env-${serverId}`" :target="target" :server-id="serverId" />
    <RepoKeyPanel :key="`key-${serverId}`" :target="target" :server-id="serverId" />
  </div>
</template>
