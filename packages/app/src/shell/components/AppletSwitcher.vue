<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { Settings } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '../use-shell';

// The applet switcher (spec 03 §4.1): one button per applet in switcher order, Settings at the bottom. App.vue shows
// it only when more than one applet is registered. On macOS its top is a drag region below the traffic lights.
const shell = useShellInternal();
const { t } = useI18n();
// The title bar, when it shows, is the drag region instead.
const dragRegion = computed(
  () => shell.platform.isElectron && shell.platform.platform === 'darwin' && !shell.titleBar.value,
);
const hasSettings = computed(() => shell.commands.exists('settings.open'));

function select(appletId: string): void {
  void shell.commands.execute('app.switchApplet', { appletId }).catch(() => undefined);
}
</script>

<template>
  <nav
    class="bg-muted/40 flex w-12 shrink-0 flex-col items-center gap-1 border-r pb-2"
    :aria-label="t('shell.switcher.label')"
    data-testid="shell.switcher"
  >
    <div v-if="dragRegion" class="h-9 w-full shrink-0" style="-webkit-app-region: drag" />
    <div v-else class="h-2 shrink-0" />
    <CommonButton
      v-for="applet in shell.registry.applets"
      :key="applet.id"
      size="icon"
      :variant="shell.workspace.activeApplet === applet.id ? 'secondary' : 'ghost'"
      :aria-label="t(applet.title)"
      :aria-current="shell.workspace.activeApplet === applet.id ? 'page' : undefined"
      :title="t(applet.title)"
      :data-testid="`shell.switcher.${applet.id}`"
      @click="select(applet.id)"
    >
      <component :is="applet.icon" class="size-5" />
    </CommonButton>
    <div class="flex-1" />
    <CommonButton
      v-if="hasSettings"
      size="icon"
      variant="ghost"
      :aria-label="t('shell.switcher.settings')"
      :title="t('shell.switcher.settings')"
      data-testid="shell.switcher.settings"
      @click="shell.commands.execute('settings.open').catch(() => undefined)"
    >
      <Settings class="size-5" />
    </CommonButton>
  </nav>
</template>
