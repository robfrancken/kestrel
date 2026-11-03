<script setup lang="ts">
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { dialectOf } from '#app/shared/dialect';
import { ReviewDialog, type ReviewLabels } from '#app/shared/edits';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell } from '#app/shell/use-shell';
import {
  createImportWizard,
  IMPORT_STEPS,
  type ImportWizard,
} from '#app/applets/database/features/transfer/composables/import-wizard';
import { useJobsStore } from '#app/applets/database/features/transfer/stores/jobs';
import { useTransferUiStore } from '#app/applets/database/features/transfer/stores/ui';
import SafetyError from '../SafetyError.vue';
import FileStep from './FileStep.vue';
import MappingStep from './MappingStep.vue';
import OptionsStep from './OptionsStep.vue';
import PreviewStep from './PreviewStep.vue';
import TargetStep from './TargetStep.vue';

// The CSV import wizard (WP 2.5 item 6). The last step imports through the safety gate: executionConfirm asks when
// the core wants a confirmation, and a read-only connection's rejection is explained, not just shown. Before that,
// the review shows the statements the import sends, with the shared edits' review dialog (SAFE-5, WP 3.1).
const ui = useTransferUiStore();
const jobs = useJobsStore();
const connections = useConnectionsStore();
const ctx = useShell();
const { t } = useI18n();

const request = computed(() => (ui.dialog?.kind === 'importCsv' ? ui.dialog : null));
const wizard = shallowRef<ImportWizard | null>(null);

watch(
  () => [request.value, ui.opened] as const,
  ([next]) => {
    if (!next) {
      wizard.value = null;
      return;
    }
    const info = connections.infos[next.connectionId];
    const config = connections.byId(next.connectionId);
    wizard.value = createImportWizard(ctx, {
      connectionId: next.connectionId,
      engine: info?.engine ?? config?.engine ?? 'postgres',
      database: next.ref?.database ?? info?.currentDatabase ?? config?.database ?? null,
      schema: next.ref?.schema ?? info?.currentSchema ?? null,
      initialRef: next.ref,
    });
  },
  { immediate: true },
);

// The engine's name when the connection has no savepoints (Amazon Redshift, WP 5.6 plan §2.6), for the options step.
// Rechecked whenever the connection's info changes while the wizard is open: a reconnect may report other capabilities.
const noSavepoints = shallowRef<string | null>(null);
const requestInfo = computed(() =>
  request.value ? connections.infos[request.value.connectionId] : undefined,
);
watch(
  requestInfo,
  async (info) => {
    noSavepoints.value = null;
    if (info?.capabilities.savepoints !== false) return;
    const drivers = await ctx.core.drivers.list().catch(() => []);
    if (requestInfo.value === info)
      noSavepoints.value = drivers.find((d) => d.engine === info.engine)?.displayName ?? info.engine;
  },
  { immediate: true },
);

// An engine without transactions (WP 5.5: ClickHouse) is never offered one: the core would refuse it.
const transactions = computed(() => requestInfo.value?.capabilities.transactions !== false);

const step = computed(() => wizard.value?.step.value ?? 'file');
const stepNumber = computed(() => IMPORT_STEPS.indexOf(step.value) + 1);
const error = computed(() => wizard.value?.error.value ?? null);
const canContinue = computed(() => wizard.value?.canContinue.value ?? false);
// UI clarity: why Next or Import (and Back, while a step loads) is disabled, or null when it isn't.
const continueBlocked = computed(() => {
  const block = wizard.value?.blocked.value ?? null;
  return block === null ? null : t(`transfer.import.blocked.${block}`);
});
const busy = computed(() => wizard.value?.busy.value ?? false);

async function primary(): Promise<void> {
  const w = wizard.value;
  if (!w) return;
  if (step.value !== 'options') {
    await w.next();
    return;
  }
  await w.openReview();
}

const review = computed(() => wizard.value?.review.value ?? null);
const reviewLabels = computed<ReviewLabels>(() => ({
  title: t('transfer.import.review.title'),
  description: t('transfer.import.review.description', {
    rows: wizard.value?.choices.value.batchRows ?? 0,
  }),
  commit: t('transfer.import.start'),
  discard: t('transfer.cancel'),
  cancel: t('transfer.back'),
  warnings: '',
  loading: '',
}));
const reviewDialect = computed(() =>
  dialectOf(request.value ? connections.byId(request.value.connectionId)?.engine : null),
);

async function commit(): Promise<void> {
  const w = wizard.value;
  if (!w) return;
  const started = await w.start();
  w.closeReview();
  if (started) {
    ui.close();
    await jobs.started(ctx.core);
  }
}
</script>

<template>
  <CommonDialog :open="wizard !== null" @update:open="(open: boolean) => !open && ui.close()">
    <CommonDialogContent v-if="wizard" class="sm:max-w-3xl" data-testid="transfer.import.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('transfer.import.title') }}</CommonDialogTitle>
        <CommonDialogDescription data-testid="transfer.import.step">{{
          t('transfer.import.stepOf', {
            step: stepNumber,
            total: IMPORT_STEPS.length,
            title: t(`transfer.import.steps.${step}`),
          })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid gap-4" @submit.prevent="primary">
        <FileStep v-if="step === 'file'" :wizard="wizard" />
        <PreviewStep v-else-if="step === 'preview'" :wizard="wizard" />
        <TargetStep v-else-if="step === 'target'" :wizard="wizard" />
        <MappingStep v-else-if="step === 'mapping'" :wizard="wizard" />
        <OptionsStep v-else :wizard="wizard" :no-savepoints="noSavepoints" :transactions="transactions" />
        <SafetyError
          v-if="error"
          :error="error"
          test-id="transfer.import"
          :read-only-text="t('transfer.readOnly.import')"
        />
        <CommonDialogFooter>
          <p
            v-if="continueBlocked"
            class="text-muted-foreground self-center text-xs sm:mr-auto"
            data-testid="transfer.import.disabledReason"
          >
            {{ continueBlocked }}
          </p>
          <CommonButton
            type="button"
            variant="outline"
            data-testid="transfer.import.cancel"
            @click="ui.close()"
            >{{ t('transfer.cancel') }}</CommonButton
          >
          <CommonButton
            v-if="step !== 'file'"
            type="button"
            variant="outline"
            :disabled="busy"
            data-testid="transfer.import.back"
            @click="wizard.back()"
            >{{ t('transfer.back') }}</CommonButton
          >
          <CommonButton
            v-if="step !== 'options'"
            type="submit"
            :disabled="!canContinue"
            :disabled-reason="continueBlocked"
            data-testid="transfer.import.next"
            >{{ t('transfer.next') }}</CommonButton
          >
          <CommonButton
            v-else
            type="submit"
            :disabled="!canContinue"
            :disabled-reason="continueBlocked"
            data-testid="transfer.import.start"
            >{{ t('transfer.import.start') }}</CommonButton
          >
        </CommonDialogFooter>
      </form>
      <!-- Nested in the wizard's content, so the dialog layers stack and the review on top takes the clicks (#85). -->
      <ReviewDialog
        :open="review !== null"
        :statements="review ?? []"
        :dialect="reviewDialect"
        :labels="reviewLabels"
        :busy="busy"
        @commit="commit"
        @discard="ui.close()"
        @cancel="wizard?.closeReview()"
      />
    </CommonDialogContent>
  </CommonDialog>
</template>
