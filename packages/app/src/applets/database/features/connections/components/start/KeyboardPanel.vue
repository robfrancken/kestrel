<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useShellInternal } from '#app/shell/use-shell';
import StartPanel from './StartPanel.vue';

// The Keyboard card (approved design): a few shortcuts worth knowing from here, with the keys the keymap really has
// (the user's overrides included). A command that isn't there, or has no key, has no row.
const KEYS = [
  { command: 'connections.new', label: 'connections.keys.newConnection' },
  { command: 'explorer.switchDatabase', label: 'connections.keys.switchDatabase' },
  { command: 'openAnything.show', label: 'connections.keys.openAnything' },
  { command: 'app.commandPalette', label: 'connections.keys.commandPalette' },
];

const shell = useShellInternal();
const { t } = useI18n();
const rows = computed(() =>
  KEYS.filter(
    ({ command }) => shell.commands.exists(command) && shell.keymap.value.chordFor(command) !== null,
  ),
);
</script>

<template>
  <StartPanel v-if="rows.length > 0" :title="t('connections.keys.title')" data-testid="connections.keys">
    <div
      v-for="row in rows"
      :key="row.command"
      class="border-line-faint text-text-2 flex h-8 items-center justify-between border-t px-3.5 text-[calc(var(--suite-ui-font-size)*12.5/13)] last:pb-0.5"
      :data-testid="`connections.keys.${row.command}`"
    >
      <span>{{ t(row.label) }}</span>
      <ShortcutHint :command-id="row.command" />
    </div>
  </StartPanel>
</template>
