<script setup lang="ts">
import type { ToolStatus } from '@suite/contracts';
import { CommonBadge, CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// Each tool the engine uses: found where, which version, whether it suits the server, and "Set path…" to point
// at another copy (stored in the transfer.toolPaths setting).
defineProps<{ tools: ToolStatus[]; needed: string[] }>();
const emit = defineEmits<{ setPath: [name: string] }>();
const { t } = useI18n();

function describe(tool: ToolStatus): string {
  const parts = tool.path
    ? [tool.version, tool.path].filter((p): p is string => Boolean(p))
    : [t('transfer.tools.notFound')];
  if (tool.compatible === false) parts.push(t('transfer.tools.incompatible'));
  if (tool.note) parts.push(tool.note);
  return parts.join(' — ');
}
</script>

<template>
  <ul
    class="grid min-w-0 gap-1.5 border-line bg-surface-1 rounded-xl border p-2 text-sm"
    data-testid="transfer.tools"
    :aria-label="t('transfer.tools.title')"
  >
    <li
      v-for="tool in tools"
      :key="tool.name"
      class="flex min-w-0 items-center gap-2"
      :data-testid="`transfer.tools.${tool.name}`"
    >
      <span class="font-mono font-medium">{{ tool.name }}</span>
      <CommonBadge v-if="needed.includes(tool.name)" variant="secondary">{{
        t('transfer.tools.used')
      }}</CommonBadge>
      <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground" :title="describe(tool)">{{
        describe(tool)
      }}</span>
      <CommonButton
        type="button"
        size="sm"
        variant="outline"
        :data-testid="`transfer.tools.${tool.name}.setPath`"
        @click="emit('setPath', tool.name)"
        >{{ t('transfer.tools.setPath') }}</CommonButton
      >
    </li>
  </ul>
</template>
