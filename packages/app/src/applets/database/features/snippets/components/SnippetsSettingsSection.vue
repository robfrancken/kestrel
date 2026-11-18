<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';

// The "Snippets" settings section (WP 5.13 plan §2.10): the library's size, and the way to the panel that edits it.
const settings = useSettingsStore();
const shell = useShell();
const { t } = useI18n();

const count = computed(() => settings.settings['snippets.library'].length);
</script>

<template>
  <div class="flex flex-col items-start gap-3" data-setting-key="snippets.library">
    <p class="text-text-2 text-sm">{{ t('snippets.settings.description') }}</p>
    <p class="text-sm" data-testid="snippets.settings.count">
      {{ count === 1 ? t('snippets.settings.countOne') : t('snippets.settings.countMany', { count }) }}
    </p>
    <CommonButton
      variant="outline"
      data-testid="snippets.settings.open"
      @click="shell.commands.execute('snippets.show')"
    >
      {{ t('snippets.settings.open') }}
    </CommonButton>
  </div>
</template>
