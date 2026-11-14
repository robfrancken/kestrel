<script setup lang="ts">
import { defineAsyncComponent, shallowRef, watchEffect } from 'vue';

import { useConnectionsUiStore } from '../stores/ui';
import OpeningDialog from './OpeningDialog.vue';
import PromptHost from './prompts/PromptHost.vue';

// The feature's dialogs (opening progress, known hosts, prompts). Mounted by the welcome view and, while a connection
// is open, by an empty status bar item: the shell has no other place a feature can put a dialog. The connection form
// is a page of the welcome view (UI-4a). The known-hosts manager loads the first time it opens and stays mounted after
// that; opening a connection needs the other two at once (PERF-2, #62).

const KnownHostsManager = defineAsyncComponent(() => import('./KnownHostsManager.vue'));

const ui = useConnectionsUiStore();
const knownHostsMounted = shallowRef(false);
watchEffect(() => {
  if (ui.knownHosts) knownHostsMounted.value = true;
});
</script>

<template>
  <OpeningDialog />
  <KnownHostsManager v-if="knownHostsMounted" />
  <PromptHost />
</template>
