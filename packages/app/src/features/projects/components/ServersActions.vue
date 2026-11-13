<script setup lang="ts">
import { Plus } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useProjectsUiStore } from '../stores/ui';

// The Servers page's main action, in its header (board SetServers v2): Add a server opens the new-Server form.
const { t } = useI18n();
const ui = useProjectsUiStore();
</script>

<template>
  <CommonButton data-testid="projects.servers.new" @click="ui.serverForm = { serverId: null, linkTo: null }">
    <Plus aria-hidden="true" />{{ t('projects.servers.new') }}
  </CommonButton>
</template>
