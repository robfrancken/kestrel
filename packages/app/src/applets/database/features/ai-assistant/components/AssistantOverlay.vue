<script setup lang="ts">
import { computed } from 'vue';

import { useAssistant } from '../composables/assistant';
import AskBox from './AskBox.vue';
import ContextDialog from './ContextDialog.vue';

// The assistant's floating parts (WP 5.17): the Ask box and the context dialog, next to the app.
const assistant = useAssistant();
const ask = computed(() => assistant?.ask.value ?? null);
</script>

<template>
  <AskBox v-if="ask" :key="ask.id" :state="ask" />
  <ContextDialog v-if="assistant" />
</template>
