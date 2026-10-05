<script setup lang="ts">
import { CommonKbd } from '@suite/ui-kit';
import { computed } from 'vue';

import { formatChord } from '../../services/keybindings';
import { useShellInternal } from '../../shell/use-shell';

// A command's current shortcut, after the user's overrides, in the platform's style (⇧⌘P or Ctrl+Shift+P).
const props = defineProps<{ commandId: string }>();
const shell = useShellInternal();
const text = computed(() => {
  const chord = shell.keymap.value.chordFor(props.commandId);
  return chord ? formatChord(chord, shell.platform.platform) : null;
});
</script>

<template>
  <CommonKbd v-if="text" :data-testid="`shared.shortcut.${commandId}`">{{ text }}</CommonKbd>
</template>
