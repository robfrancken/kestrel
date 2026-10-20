<script setup lang="ts">
import { FileCode } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { editorArgs } from '../composables/origins';
import { useTabActions } from '../composables/tab-actions';
import type { QueryEvent } from '../stores/runs';
import type { TargetChoice } from '../stores/targets';

// Where a query came from (query-lens design §3.1 "Origin chip"): `code://<scratchpad>:3` moves the editor to that
// line; a file inside the run's Project or picked folder opens through shell.openInEditor when that command is there
// (composables/origins.ts), else `path:line` is copied. An origin is never opened any other way.
const OPEN_IN_EDITOR = 'shell.openInEditor';
const props = defineProps<{
  origin: NonNullable<QueryEvent['origin']>;
  target: TargetChoice;
  testId: string;
}>();
const { t } = useI18n();
const shell = useShell();
const actions = useTabActions();

const scratchpad = computed(() => props.origin.file.startsWith('code://'));
const label = computed(() =>
  scratchpad.value
    ? t('code.origin.line', { line: props.origin.line })
    : t('code.origin.file', { file: props.origin.file, line: props.origin.line }),
);
async function follow(): Promise<void> {
  const { file, line } = props.origin;
  if (scratchpad.value) {
    actions?.revealLine(line);
    return;
  }
  const args = shell.commands.exists(OPEN_IN_EDITOR) ? editorArgs(props.origin, props.target) : null;
  if (args) {
    await shell.commands.execute(OPEN_IN_EDITOR, args).catch(() => undefined);
    return;
  }
  await shell.platform.clipboard.writeText(`${file}:${line}`);
  shell.toasts.show({ kind: 'success', title: t('code.origin.copied', { place: `${file}:${line}` }) });
}
</script>

<template>
  <CommonButton
    variant="ghost"
    size="xs"
    class="text-text-2 h-5 max-w-56 shrink-0 gap-1 px-1 font-mono text-xs"
    :title="scratchpad ? t('code.origin.reveal') : `${origin.file}:${origin.line}`"
    :data-testid="testId"
    @click="follow"
  >
    <FileCode v-if="!scratchpad" class="size-3 shrink-0" aria-hidden="true" />
    <span class="min-w-0 truncate">{{ label }}</span>
  </CommonButton>
</template>
