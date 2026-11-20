<script setup lang="ts">
import type { SuiteError, TestResult, TestStep } from '@suite/contracts';
import { CommonButton, CommonStatusLine } from '@suite/ui-kit';
import { STATUS_ICONS } from '#app/shared/icons';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { nextStep } from '#app/shared/error-text';
import { useShell } from '#app/shell/use-shell';
import { cloudGuidance } from '../cloud/validation';
import { formatDuration } from '../composables/format';

// The steps of connections.test (WP 1.11 scope item 3): every SSH hop, TCP, TLS, auth and ready, each with its
// status, duration and error, and a hint for the errors people can fix themselves. Database 1.x §7.1 adds the
// pre-connect command first (its message: the program it found) and the startup SQL after auth (the statement count).
// WP 5.19 adds the cloud tunnel (after the SSH hops) and the sign-in token (before auth); a cloud tool's failure gets
// the form's guidance for its reason, with the core's hint, which names the exact command, after it. Any other failure
// gets the shared next step for its code (UI clarity audit, third pass). The outcome leads as a status line (UI-4a,
// board NebAdd), the steps under it. A database in a file (`file`) has no TLS or sign-in, so those steps show only if
// one failed, and its connect step is opening the file (hunt 5, F14). A new file New… named isn't opened by a test,
// which would make it: the core answers ok with no steps, and the outcome says Save makes it (hunt 5, design call 9).
const props = defineProps<{ result: TestResult | null; error: SuiteError | null; file?: boolean }>();
const ctx = useShell();
const { t } = useI18n();

const HINTS: Record<string, string> = {
  SSH_HOST_KEY_MISMATCH: 'connections.test.hints.hostKey',
  AUTH_FAILED: 'connections.test.hints.auth',
  TLS_ERROR: 'connections.test.hints.tls',
};

const newFile = computed(
  () => props.file === true && props.result?.ok === true && props.result.steps.length === 0,
);
/** The network steps a file never goes through. */
const NOT_FOR_FILES: ReadonlySet<TestStep['step']> = new Set(['tls', 'auth']);
const steps = computed(() =>
  (props.result?.steps ?? []).filter(
    (step) => !(props.file && NOT_FOR_FILES.has(step.step) && step.status !== 'error'),
  ),
);
const label = (step: TestStep): string => {
  if (step.step === 'sshHop') return t('connections.test.steps.sshHop', { n: (step.hop ?? 0) + 1 });
  return t(`connections.test.steps.${props.file && step.step === 'tcp' ? 'file' : step.step}`);
};
const failure = computed(() => props.result?.steps.find((s) => s.status === 'error')?.error ?? null);
const cloud = computed(() => cloudGuidance(failure.value));
const hint = computed(() => {
  const error = failure.value;
  if (!error) return null;
  const own = cloud.value ?? HINTS[error.code];
  return own ? t(own) : nextStep(error, ctx.i18n);
});
</script>

<template>
  <ErrorBlock v-if="error" :error="error" data-testid="connections.test.error" />
  <section v-else-if="result" class="grid gap-2" data-testid="connections.test.result">
    <CommonStatusLine
      :tone="newFile ? 'neutral' : result.ok ? 'success' : 'danger'"
      class="text-text font-medium"
      >{{
        newFile
          ? t('connections.test.newFile')
          : result.ok
            ? t('connections.test.ok', { version: result.serverVersion ?? '' })
            : t('connections.test.failed')
      }}</CommonStatusLine
    >
    <ol class="grid gap-1 text-sm">
      <li
        v-for="(step, index) in steps"
        :key="index"
        class="grid grid-cols-[auto_1fr_auto] items-start gap-2"
        :data-status="step.status"
        :data-testid="`connections.test.step.${index}`"
      >
        <component
          :is="STATUS_ICONS.ok"
          v-if="step.status === 'ok'"
          class="mt-0.5 size-4 text-[var(--env-development)]"
        />
        <component
          :is="STATUS_ICONS.error"
          v-else-if="step.status === 'error'"
          class="text-destructive mt-0.5 size-4"
        />
        <component :is="STATUS_ICONS.skipped" v-else class="text-muted-foreground mt-0.5 size-4" />
        <span>
          {{ label(step) }}
          <span class="sr-only">{{ t(`connections.test.status.${step.status}`) }}</span>
          <span
            v-if="step.status === 'error'"
            class="text-destructive block font-mono text-xs whitespace-pre-wrap"
            >{{ step.error?.message ?? step.message ?? '' }}</span
          >
          <span
            v-else-if="step.status === 'ok' && step.message"
            class="text-muted-foreground block text-xs break-all"
            :data-testid="`connections.test.step.${index}.message`"
            >{{ step.message }}</span
          >
          <span v-else-if="step.status === 'skipped'" class="text-muted-foreground text-xs">
            {{ t('connections.test.status.skipped') }}</span
          >
        </span>
        <span class="text-muted-foreground text-xs tabular-nums">{{ formatDuration(step.durationMs) }}</span>
      </li>
    </ol>
    <div
      v-if="hint"
      class="text-muted-foreground flex flex-wrap items-center gap-2 text-sm"
      data-testid="connections.test.hint"
    >
      {{ hint }}
      <span v-if="cloud && failure?.hint" class="basis-full" data-testid="connections.test.hint.core">{{
        failure.hint
      }}</span>
      <CommonButton
        v-if="failure?.code === 'SSH_HOST_KEY_MISMATCH'"
        type="button"
        variant="link"
        class="h-auto p-0"
        data-testid="connections.test.manageKnownHosts"
        @click="ctx.commands.execute('connections.manageKnownHosts')"
        >{{ t('connections.command.manageKnownHosts') }}</CommonButton
      >
    </div>
  </section>
</template>
