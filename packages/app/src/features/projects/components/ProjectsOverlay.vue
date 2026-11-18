<script setup lang="ts">
import { defineAsyncComponent } from 'vue';

import { useProjectsUiStore } from '../stores/ui';
import PromptHost from './PromptHost.vue';

// The feature's dialogs, next to the app (a shell overlay): they open without a connection, in any applet and over the
// Projects page. The prompts show whatever `labs.projects` says; the rest only open through commands that need it.
const ui = useProjectsUiStore();
const OpenFolderDialog = defineAsyncComponent(() => import('./OpenFolderDialog.vue'));
const ServerFormDialog = defineAsyncComponent(() => import('./ServerFormDialog.vue'));
</script>

<template>
  <OpenFolderDialog v-if="ui.openFolder !== null" :key="ui.openFolder" :root-path="ui.openFolder" />
  <ServerFormDialog
    v-if="ui.serverForm !== null"
    :key="ui.serverForm.serverId ?? 'new'"
    :server-id="ui.serverForm.serverId"
    :link-to="ui.serverForm.linkTo"
  />
  <PromptHost />
</template>
