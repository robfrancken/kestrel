<script setup lang="ts">
import type { MonitorServerDetail } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonRadioGroup,
  CommonRadioGroupItem,
} from '@suite/ui-kit';
import { shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// Mute notifications… (monitor applet design §4.11, §5.3): for an hour, a day, a week or until you unmute. Alerts are
// still kept and shown, marked Muted; nothing is notified. A muted server offers Unmute.
const props = defineProps<{ server: MonitorServerDetail }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ changed: [] }>();
const { t } = useI18n();
const ctx = useShell();

const CHOICES = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, forever: null } as const;
type Choice = keyof typeof CHOICES;
const choice = shallowRef<Choice>('day');
watch(open, (now) => {
  if (now) choice.value = 'day';
});

async function apply(until: string | null): Promise<void> {
  await ctx.core.monitor.servers.mute({ serverId: props.server.serverId, until });
  open.value = false;
  emit('changed');
}
const mute = (): Promise<void> => {
  const ms = CHOICES[choice.value];
  return apply(ms === null ? 'forever' : new Date(Date.now() + ms).toISOString());
};
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="sm:max-w-sm" data-testid="monitor.mute.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('monitor.mute.title', { server: server.name }) }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('monitor.mute.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <CommonRadioGroup v-model="choice" class="flex flex-col gap-2" :aria-label="t('monitor.mute.for')">
        <label
          v-for="(_, key) in CHOICES"
          :key="key"
          class="flex cursor-pointer items-center gap-2.5 text-sm"
        >
          <CommonRadioGroupItem :value="key" :data-testid="`monitor.mute.${key}`" />{{
            t(`monitor.mute.choice.${key}`)
          }}
        </label>
      </CommonRadioGroup>
      <CommonDialogFooter class="sm:justify-between">
        <CommonButton
          v-if="server.mutedUntil"
          variant="ghost"
          data-testid="monitor.mute.unmute"
          @click="apply(null)"
          >{{ t('monitor.mute.unmute') }}</CommonButton
        >
        <span v-else />
        <span class="flex gap-2">
          <CommonButton variant="secondary" data-testid="monitor.mute.cancel" @click="open = false">{{
            t('monitor.mute.cancel')
          }}</CommonButton>
          <CommonButton data-testid="monitor.mute.confirm" @click="mute">{{
            t('monitor.mute.confirm')
          }}</CommonButton>
        </span>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
