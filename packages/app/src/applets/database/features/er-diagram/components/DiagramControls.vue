<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { Fullscreen, LayoutGrid, ZoomIn, ZoomOut } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import type { DiagramSession } from '../composables/session';

// The canvas's own controls (WP 5.8 plan §2.6; UI-15, board NebER): zoom out, the zoom level, zoom in, Fit and
// Re-layout, floating at the canvas's bottom right. Each says why it's off while there's no diagram to act on.
const props = defineProps<{ session: DiagramSession }>();
const { t } = useI18n();
const shell = useShell();

// UI clarity: why the zoom and re-layout buttons are disabled, or null when they aren't.
const blocked = computed(() => {
  switch (props.session.status.value) {
    case 'ready':
      return null;
    case 'empty':
      return t('erDiagram.toolbar.blocked.empty');
    case 'tooMany':
      return t('erDiagram.toolbar.blocked.tooMany');
    case 'cancelled':
    case 'failed':
      return t('erDiagram.toolbar.blocked.notLoaded');
    default:
      return t('erDiagram.toolbar.blocked.loading');
  }
});
const zoom = computed(() => Math.round(props.session.zoom.value * 100));
const run = (command: string): void => void shell.commands.execute(command);
</script>

<template>
  <div
    role="toolbar"
    :aria-label="t('erDiagram.controls.label')"
    class="bg-surface-1 border-line flex items-center gap-0.5 rounded-lg border p-1 shadow-sm"
    data-testid="erDiagram.controls"
  >
    <CommonButton
      variant="ghost"
      size="icon-sm"
      :aria-label="t('erDiagram.toolbar.zoomOut')"
      :title="blocked ? undefined : t('erDiagram.toolbar.zoomOut')"
      :disabled-reason="blocked"
      data-testid="erDiagram.toolbar.zoomOut"
      @click="run('erDiagram.zoomOut')"
    >
      <ZoomOut class="size-3.5" />
    </CommonButton>
    <span class="text-text-2 w-12 text-center text-xs tabular-nums" data-testid="erDiagram.toolbar.zoomLevel">
      {{ t('erDiagram.toolbar.zoomLevel', { n: zoom }) }}
    </span>
    <CommonButton
      variant="ghost"
      size="icon-sm"
      :aria-label="t('erDiagram.toolbar.zoomIn')"
      :title="blocked ? undefined : t('erDiagram.toolbar.zoomIn')"
      :disabled-reason="blocked"
      data-testid="erDiagram.toolbar.zoomIn"
      @click="run('erDiagram.zoomIn')"
    >
      <ZoomIn class="size-3.5" />
    </CommonButton>
    <CommonButton
      variant="ghost"
      size="icon-sm"
      :aria-label="t('erDiagram.toolbar.fit')"
      :title="blocked ? undefined : t('erDiagram.toolbar.fit')"
      :disabled-reason="blocked"
      data-testid="erDiagram.toolbar.fit"
      @click="run('erDiagram.fit')"
    >
      <Fullscreen class="size-3.5" />
    </CommonButton>
    <CommonButton
      variant="ghost"
      size="sm"
      :disabled-reason="blocked"
      data-testid="erDiagram.toolbar.relayout"
      @click="session.relayout()"
    >
      <LayoutGrid class="size-3.5" />{{ t('erDiagram.toolbar.relayout') }}
    </CommonButton>
  </div>
</template>
