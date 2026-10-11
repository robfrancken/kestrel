<script setup lang="ts">
import {
  CommonAlert,
  CommonAlertDescription,
  CommonAlertTitle,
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

import ErrorBlock from '../../../../../../shared/components/ErrorBlock.vue';
import { useConnectionsStore } from '../../../../../../shell/stores/connections';
import { useShell } from '../../../../../../shell/use-shell';
import {
  createImportWizard,
  IMPORT_STEPS,
  isReadOnlyError,
  type ImportWizard,
} from '../../composables/import-wizard';
import { useJobsStore } from '../../stores/jobs';
import { useTransferUiStore } from '../../stores/ui';
import FileStep from './FileStep.vue';
import MappingStep from './MappingStep.vue';
import OptionsStep from './OptionsStep.vue';
import PreviewStep from './PreviewStep.vue';
import TargetStep from './TargetStep.vue';

// The CSV import wizard (WP 2.5 item 6). The last step imports through the safety gate: executionConfirm asks when
// the core wants a confirmation, and a read-only connection's rejection is explained, not just shown.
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

const step = computed(() => wizard.value?.step.value ?? 'file');
const stepNumber = computed(() => IMPORT_STEPS.indexOf(step.value) + 1);
const error = computed(() => wizard.value?.error.value ?? null);
const readOnly = computed(() => isReadOnlyError(error.value));
const canContinue = computed(() => wizard.value?.canContinue.value ?? false);
const busy = computed(() => wizard.value?.busy.value ?? false);

async function primary(): Promise<void> {
  const w = wizard.value;
  if (!w) return;
  if (step.value !== 'options') {
    await w.next();
    return;
  }
  if (await w.start()) {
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
        <OptionsStep v-else :wizard="wizard" />
        <CommonAlert v-if="readOnly" variant="destructive" data-testid="transfer.import.readOnly">
          <CommonAlertTitle>{{ t('transfer.readOnly.title') }}</CommonAlertTitle>
          <CommonAlertDescription>{{ t('transfer.readOnly.import') }}</CommonAlertDescription>
        </CommonAlert>
        <ErrorBlock v-else-if="error" :error="error" data-testid="transfer.import.error" />
        <CommonDialogFooter>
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
            data-testid="transfer.import.next"
            >{{ t('transfer.next') }}</CommonButton
          >
          <CommonButton v-else type="submit" :disabled="!canContinue" data-testid="transfer.import.start">{{
            t('transfer.import.start')
          }}</CommonButton>
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>
