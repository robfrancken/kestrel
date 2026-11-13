<script setup lang="ts">
import { CommonButton, CommonCard, CommonChip, CommonIconTile, CommonPageHeader } from '@suite/ui-kit';
import { ArrowRight, Check, Upload } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { dialectOf } from '#app/shared/dialect';
import { ReviewDialog, type ReviewLabels } from '#app/shared/edits';
import { useConnectionsStore } from '#app/shell/stores/connections';
import type { TabOf } from '#app/shell/types';
import { useShell } from '#app/shell/use-shell';
import {
  createImportWizard,
  type ImportStep,
} from '#app/applets/database/features/transfer/composables/import-wizard';
import { useJobsStore } from '#app/applets/database/features/transfer/stores/jobs';
import type { ImportPayload } from '#app/applets/database/features/transfer/types';
import SafetyError from '../SafetyError.vue';
import FileStep from './FileStep.vue';
import MappingStep from './MappingStep.vue';
import OptionsStep from './OptionsStep.vue';
import PreviewStep from './PreviewStep.vue';
import TargetStep from './TargetStep.vue';

// The CSV import (WP 2.5 item 6; UI-15, board NebImport) as a page in its own tab, not a dialog: three steps on one
// page (the file, matching the columns, checking and importing), each step that's done summed up in words. The
// wizard's own five steps sit under them (the file and its preview; the target and the mapping; the options). The
// last step imports through the safety gate: executionConfirm asks when the core wants a confirmation, and a
// read-only connection's rejection is explained, not just shown. Before that, the review shows the statements the
// import sends, with the shared edits' review dialog (SAFE-5, WP 3.1). Nothing is written until then.
const props = defineProps<{ tab: TabOf<ImportPayload> }>();
const jobs = useJobsStore();
const connections = useConnectionsStore();
const ctx = useShell();
const { t } = useI18n();

const connectionId = computed(() => props.tab.connectionId ?? '');
const initialRef = computed(() => props.tab.payload.ref);
const info = computed(() => connections.infos[connectionId.value]);
const config = computed(() => connections.byId(connectionId.value));

const wizard = createImportWizard(ctx, {
  connectionId: connectionId.value,
  engine: info.value?.engine ?? config.value?.engine ?? 'postgres',
  database: initialRef.value?.database ?? info.value?.currentDatabase ?? config.value?.database ?? null,
  schema: initialRef.value?.schema ?? info.value?.currentSchema ?? null,
  initialRef: initialRef.value,
});

// The engine's name when the connection has no savepoints (Amazon Redshift, WP 5.6 plan §2.6), for the options step.
// Rechecked whenever the connection's info changes while the page is open: a reconnect may report other capabilities.
const noSavepoints = shallowRef<string | null>(null);
watch(
  info,
  async (current) => {
    noSavepoints.value = null;
    if (current?.capabilities.savepoints !== false) return;
    const drivers = await ctx.core.drivers.list().catch(() => []);
    if (info.value === current)
      noSavepoints.value = drivers.find((d) => d.engine === current.engine)?.displayName ?? current.engine;
  },
  { immediate: true },
);

// An engine without transactions (WP 5.5: ClickHouse) is never offered one: the core would refuse it.
const transactions = computed(() => info.value?.capabilities.transactions !== false);

/** The page's three steps, each over one or two of the wizard's own. */
const STAGES = [
  { id: 'file', steps: ['file', 'preview'] },
  { id: 'match', steps: ['target', 'mapping'] },
  { id: 'check', steps: ['options'] },
] as const satisfies readonly { id: string; steps: readonly ImportStep[] }[];
const step = computed(() => wizard.step.value);
const stage = computed(() =>
  STAGES.findIndex((s) => (s.steps as readonly ImportStep[]).includes(step.value)),
);

const fileName = computed(() => wizard.filePath.value.split(/[\\/]/).pop() ?? '');
const target = computed(() =>
  wizard.targetKind.value === 'new' ? wizard.newName.value : wizard.existingName.value,
);
/** What a step that's done amounts to, in words. */
function doneText(index: number): string {
  if (index === 0) {
    const rows = wizard.preview.value?.rowEstimate ?? null;
    return rows === null
      ? fileName.value
      : t('transfer.import.page.fileDone', { file: fileName.value, rows: rows.toLocaleString() }, rows);
  }
  return t('transfer.import.page.matchDone', { table: target.value });
}

const error = computed(() => wizard.error.value);
const canContinue = computed(() => wizard.canContinue.value);
// UI clarity: why Next or Import (and Back, while a step loads) is disabled, or null when it isn't.
const continueBlocked = computed(() => {
  const block = wizard.blocked.value;
  return block === null ? null : t(`transfer.import.blocked.${block}`);
});
const busy = computed(() => wizard.busy.value);
const nextLabel = computed(() => {
  const next = STAGES[stage.value + 1];
  const leaves = step.value === STAGES[stage.value]?.steps.at(-1);
  return leaves && next ? t(`transfer.import.page.next.${next.id}`) : t('transfer.next');
});

const close = (): void => void ctx.tabs.close(props.tab.id);

async function primary(): Promise<void> {
  if (step.value !== 'options') {
    await wizard.next();
    return;
  }
  await wizard.openReview();
}

const review = computed(() => wizard.review.value);
const reviewLabels = computed<ReviewLabels>(() => ({
  title: t('transfer.import.review.title'),
  description: t('transfer.import.review.description', { rows: wizard.choices.value.batchRows }),
  commit: t('transfer.import.start'),
  discard: t('transfer.cancel'),
  cancel: t('transfer.back'),
  warnings: '',
  loading: '',
}));
const reviewDialect = computed(() => dialectOf(config.value?.engine));

async function commit(): Promise<void> {
  const started = await wizard.start();
  wizard.closeReview();
  if (started) {
    close();
    await jobs.started(ctx.core);
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col overflow-auto" data-testid="transfer.import.page">
    <CommonPageHeader :menu-label="t('transfer.import.title')" class="px-6 pt-5 pb-3">
      <template #lead>
        <CommonIconTile :size="44" applet="database"><Upload aria-hidden="true" /></CommonIconTile>
      </template>
      <template v-if="initialRef" #breadcrumb>
        <span translate="no">{{ initialRef.name }}</span>
      </template>
      <template #title>
        <span data-testid="transfer.import.title">{{
          initialRef
            ? t('transfer.import.page.titleInto', { table: initialRef.name })
            : t('transfer.import.title')
        }}</span>
      </template>
      <template #status>
        <div class="flex flex-wrap items-center gap-2" data-testid="transfer.import.status">
          <CommonChip v-if="config" translate="no">{{ config.name }}</CommonChip>
          <EnvironmentBadge v-if="config" :environment="config.environment" :color="config.color" />
          <span class="text-text-2 text-xs">{{ t('transfer.import.page.status') }}</span>
        </div>
      </template>
    </CommonPageHeader>

    <form class="flex max-w-[52rem] flex-col gap-5 px-6 pb-6" @submit.prevent="primary">
      <CommonCard class="px-5 py-4">
        <ol
          class="m-0 flex list-none flex-wrap items-center gap-3 p-0"
          :aria-label="t('transfer.import.page.steps')"
          data-testid="transfer.import.step"
        >
          <li
            v-for="(each, index) in STAGES"
            :key="each.id"
            class="flex min-w-0 items-center gap-2.5 not-last:flex-1"
            :class="index < stage ? 'text-text-2' : index === stage ? 'text-text font-medium' : 'text-text-3'"
            :aria-current="index === stage ? 'step' : undefined"
            :data-testid="`transfer.import.stage.${each.id}`"
          >
            <span
              aria-hidden="true"
              class="flex size-[22px] shrink-0 items-center justify-center rounded-full text-xs"
              :class="
                index < stage
                  ? 'bg-success-soft text-success'
                  : index === stage
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-surface-3 text-text-3'
              "
            >
              <Check v-if="index < stage" class="size-3" />
              <template v-else>{{ index + 1 }}</template>
            </span>
            <span class="truncate" translate="no">{{
              index < stage ? doneText(index) : t(`transfer.import.page.stage.${each.id}`)
            }}</span>
            <span v-if="index < STAGES.length - 1" class="bg-line h-px min-w-6 flex-1" aria-hidden="true" />
          </li>
        </ol>
      </CommonCard>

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

      <div class="flex flex-wrap items-center justify-end gap-2">
        <p
          class="text-text-2 mr-auto text-sm"
          :data-testid="continueBlocked ? 'transfer.import.disabledReason' : undefined"
        >
          {{ continueBlocked ?? t('transfer.import.page.nothingYet') }}
        </p>
        <CommonButton type="button" variant="secondary" data-testid="transfer.import.cancel" @click="close">{{
          t('transfer.cancel')
        }}</CommonButton>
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
          ><ArrowRight aria-hidden="true" />{{ nextLabel }}</CommonButton
        >
        <CommonButton
          v-else
          type="submit"
          :disabled="!canContinue"
          :disabled-reason="continueBlocked"
          data-testid="transfer.import.start"
          >{{ t('transfer.import.start') }}</CommonButton
        >
      </div>
    </form>
    <ReviewDialog
      :open="review !== null"
      :statements="review ?? []"
      :dialect="reviewDialect"
      :labels="reviewLabels"
      :busy="busy"
      @commit="commit"
      @discard="close"
      @cancel="wizard.closeReview()"
    />
  </div>
</template>
