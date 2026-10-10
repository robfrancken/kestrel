<script setup lang="ts">
import ConnectionForm from './ConnectionForm.vue';
import KnownHostsManager from './KnownHostsManager.vue';
import OpeningDialog from './OpeningDialog.vue';
import PromptHost from './prompts/PromptHost.vue';

// The feature's dialogs (connection form, opening progress, known hosts, prompts). Mounted by the welcome view and,
// while a connection is open, by an empty status bar item: the shell has no other place a feature can put a dialog.
</script>

<template>
  <ConnectionForm />
  <OpeningDialog />
  <KnownHostsManager />
  <PromptHost />
</template>
