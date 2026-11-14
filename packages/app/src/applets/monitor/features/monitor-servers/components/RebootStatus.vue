<script setup lang="ts">
import { toSuiteError, type MonitorReboot, type SuiteError } from '@suite/contracts';
import { CommonBadge, CommonButton, CommonChip, CommonSpinner, type CommonStatusTone } from '@suite/ui-kit';
import { computed, onUnmounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import { useShell } from '#app/shell/use-shell';

// A reboot, waited for and checked (monitor applet design §4.9, MON-33), as monitor.reboot.changed tells it: scheduled
// a minute ahead, with the seconds left and Cancel; then going down, coming back and the check, each as a line with a
// spinner; then how it ended: back on the expected kernel with every watched service running, not back, back with
// another kernel or a service down, or cancelled. A finished one stays as a line until the next.
const props = defineProps<{ reboot: MonitorReboot; serverName: string }>();
const { t } = useI18n();
const ctx = useShell();
/** The seconds left tick by the second (the shell's clock ticks by the minute). */
const now = shallowRef(Date.now());
const tick = setInterval(() => (now.value = Date.now()), 1000);
onUnmounted(() => clearInterval(tick));

const failure = shallowRef<SuiteError | null>(null);
const cancelling = shallowRef(false);
const TIME = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

const UNDER_WAY: ReadonlySet<MonitorReboot['state']> = new Set(['goingDown', 'returning', 'verifying']);
const TONES: Partial<Record<MonitorReboot['state'], CommonStatusTone>> = {
  done: 'success',
  notBack: 'danger',
  checkFailed: 'warning',
  cancelled: 'neutral',
};
const left = computed(() => Math.max(0, Math.ceil((Date.parse(props.reboot.at) - now.value) / 1000)));
const line = computed((): string => {
  const r = props.reboot;
  const server = props.serverName;
  switch (r.state) {
    case 'scheduled':
      return t(
        'monitor.reboot.scheduled',
        { time: TIME.format(new Date(r.at)), count: left.value },
        left.value,
      );
    case 'done':
      return r.kernel ? t('monitor.reboot.doneOn', { kernel: r.kernel }) : t('monitor.reboot.done');
    case 'checkFailed':
      return r.kernel !== null && r.expectedKernel !== null && r.kernel !== r.expectedKernel
        ? t('monitor.reboot.otherKernel', { server, kernel: r.kernel, expected: r.expectedKernel })
        : t('monitor.reboot.servicesDown', { server, services: r.servicesDown.join(', ') });
    default:
      return t(`monitor.reboot.${r.state}`, { server });
  }
});

async function cancel(): Promise<void> {
  if (cancelling.value) return;
  [cancelling.value, failure.value] = [true, null];
  try {
    await ctx.core.monitor.reboot.cancel({ serverId: props.reboot.serverId });
  } catch (error) {
    failure.value = toSuiteError(error);
  } finally {
    cancelling.value = false;
  }
}
</script>

<template>
  <div
    class="flex flex-col gap-1.5"
    role="status"
    :data-state="reboot.state"
    data-testid="monitor.reboot.state"
  >
    <p class="m-0 flex flex-wrap items-center gap-2 text-sm">
      <CommonSpinner v-if="UNDER_WAY.has(reboot.state)" class="size-3.5" aria-hidden="true" />
      <CommonBadge v-else-if="TONES[reboot.state]" :tone="TONES[reboot.state]!">{{
        t(`monitor.reboot.badge.${reboot.state}`)
      }}</CommonBadge>
      <span class="text-text" data-testid="monitor.reboot.line">{{ line }}</span>
      <CommonButton
        v-if="reboot.state === 'scheduled'"
        variant="secondary"
        size="sm"
        :disabled="cancelling"
        data-testid="monitor.updates.cancelReboot"
        @click="cancel"
        >{{ t('monitor.reboot.cancel') }}</CommonButton
      >
    </p>
    <span
      v-if="reboot.state === 'checkFailed' && reboot.servicesDown.length > 0"
      class="flex flex-wrap gap-1.5"
    >
      <CommonChip v-for="name in reboot.servicesDown" :key="name" mono translate="no">{{ name }}</CommonChip>
    </span>
    <p v-if="failure" role="alert" class="text-danger m-0 text-xs" data-testid="monitor.reboot.error">
      {{ errorText(failure, ctx.i18n) }}
    </p>
  </div>
</template>
