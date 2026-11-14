<script setup lang="ts">
import type { MonitorServerDetail } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// Stop watching… (monitor applet design §5.3, MON-2): ends every check, and offers to delete what was read. Left
// unticked, the local data stays, so watching the server again picks up where it left off.
const props = defineProps<{ server: MonitorServerDetail }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ stopped: [] }>();
const { t } = useI18n();
const ctx = useShell();

const deleteData = shallowRef(false);
const busy = shallowRef(false);
watch(open, (now) => {
  if (now) deleteData.value = false;
});

async function stop(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await ctx.core.monitor.servers.unwatch({ serverId: props.server.serverId, deleteData: deleteData.value });
    open.value = false;
    emit('stopped');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="sm:max-w-md" data-testid="monitor.unwatch.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          t('monitor.server.unwatch.title', { server: server.name })
        }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('monitor.server.unwatch.message') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <label class="text-text flex cursor-pointer items-start gap-2.5 text-sm">
        <CommonCheckbox
          :model-value="deleteData"
          class="mt-0.5"
          data-testid="monitor.unwatch.deleteData"
          @update:model-value="(checked: boolean | 'indeterminate') => (deleteData = checked === true)"
        />{{ t('monitor.server.unwatch.deleteData') }}
      </label>
      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="monitor.unwatch.cancel" @click="open = false">{{
          t('monitor.server.unwatch.cancel')
        }}</CommonButton>
        <CommonButton
          :variant="deleteData ? 'destructive' : 'default'"
          :disabled="busy"
          data-testid="monitor.unwatch.confirm"
          @click="stop"
          >{{ t('monitor.server.unwatch.confirm') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
