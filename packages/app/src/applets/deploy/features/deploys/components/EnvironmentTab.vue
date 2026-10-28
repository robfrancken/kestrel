<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';

import { useServerChoice } from '../composables/server-choice';
import EnvEditor from './EnvEditor.vue';
import RepoKeyPanel from './RepoKeyPanel.vue';
import ServerPicker from './ServerPicker.vue';

// The Environment tab (deploy applet design §4.1, deploy Phase 2 plan §3.6): the environment's .env keys and its deploy
// key, on each of its Servers. With several Servers, a picker chooses which one, the migrate Server first; each has
// its own .env and key.
const props = defineProps<{ target: DeployTarget }>();
const serverId = useServerChoice(() => props.target);
</script>

<template>
  <div class="grid max-w-3xl gap-5 px-4 py-3" data-testid="deploy.environment">
    <ServerPicker v-model="serverId" :servers="target.servers" tab="env" />
    <EnvEditor :key="`env-${serverId}`" :target="target" :server-id="serverId" />
    <RepoKeyPanel :key="`key-${serverId}`" :target="target" :server-id="serverId" />
  </div>
</template>
