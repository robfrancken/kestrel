<script setup lang="ts">
import { defineAsyncComponent, shallowRef, watchEffect } from 'vue';

import { useConnectionsUiStore } from '../stores/ui';
import OpeningDialog from './OpeningDialog.vue';
import PromptHost from './prompts/PromptHost.vue';

// The feature's dialogs (connection form, opening progress, known hosts, prompts). Mounted by the welcome view and,
// while a connection is open, by an empty status bar item: the shell has no other place a feature can put a dialog.
// The form and the known-hosts manager load the first time they open and stay mounted after that; opening a
// connection needs the other two at once (PERF-2, #62).

const ConnectionForm = defineAsyncComponent(() => import('./ConnectionForm.vue'));
const KnownHostsManager = defineAsyncComponent(() => import('./KnownHostsManager.vue'));

const ui = useConnectionsUiStore();
const formMounted = shallowRef(false);
const knownHostsMounted = shallowRef(false);
watchEffect(() => {
  if (ui.form) formMounted.value = true;
  if (ui.knownHosts) knownHostsMounted.value = true;
});
</script>

<template>
  <ConnectionForm v-if="formMounted" />
  <OpeningDialog />
  <KnownHostsManager v-if="knownHostsMounted" />
  <PromptHost />
</template>
