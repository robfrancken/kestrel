<script setup lang="ts">
import type { ExternalSource } from '@suite/contracts';
import {
  CommonAlert,
  CommonAlertDescription,
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed, onMounted, shallowRef } from 'vue';
import type { ConnectionGroup } from '@suite/contracts';
import { useImportWizard } from '../composables/use-import-wizard';
import { useWizardContext, useWizardT } from '../composables/wizard-host';
import CandidatesStep from './steps/CandidatesStep.vue';
import GroupStep from './steps/GroupStep.vue';
import PasswordsStep from './steps/PasswordsStep.vue';
import SourceStep from './steps/SourceStep.vue';
import SummaryStep from './steps/SummaryStep.vue';

// The import wizard dialog (WP 2.8 item 5). Every control is a button, checkbox or select, so it works from the
// keyboard alone: Tab moves, Space toggles, Enter activates, Escape cancels.
// `startAt`: open at that app's connections (the start page's Import buttons); for an app whose file the user
// chooses, that means asking for the file (ROB-130).
const props = defineProps<{ startAt?: ExternalSource }>();
const emit = defineEmits<{ close: [] }>();
const context = useWizardContext();
const shell = context.feature;
const t = useWizardT();
const wizard = useImportWizard(shell.core, { onImported: () => context.refreshConnections() });
const { step, busy, error, source, canContinue } = wizard;

const STEP_NUMBER = { source: 1, candidates: 2, passwords: 3, group: 4, summary: 5 } as const;
const sourceName = computed(() =>
  source.value === null ? '' : t(`import-connections.sources.${source.value}`),
);

// UI clarity: why Next is disabled, or null when it isn't (while reading, the spinner says so).
const nextBlocked = computed(() =>
  busy.value || canContinue.value ? null : t('import-connections.candidates.noneSelected'),
);

/** Existing groups for the target-group step. */
const groups = shallowRef<ConnectionGroup[]>([]);

onMounted(() => {
  void wizard.load().then(() => (props.startAt === undefined ? undefined : start(props.startAt)));
  void shell.core.connections.list().then((list) => (groups.value = list.groups));
});

function start(chosen: ExternalSource): Promise<void> {
  const detected = wizard.sources.value.find((s) => s.source === chosen);
  return detected?.status === 'chooseFile' ? chooseFile(chosen) : wizard.choose(chosen);
}

/**
 * "Choose file…": the system file dialog in the desktop app, which grants the core that file (ROB-99), a path prompt
 * in the browser.
 */
async function chooseFile(chosen: ExternalSource): Promise<void> {
  const name = t(`import-connections.sources.${chosen}`);
  let file: string | null;
  if (shell.platform.isElectron) {
    const picked = await shell.platform.openFile({ title: name, grant: 'import' });
    file = picked?.[0] ?? null;
  } else {
    file = await shell.dialogs.prompt({
      title: t('import-connections.source.pathPrompt', { source: name }),
      label: t('import-connections.source.pathLabel'),
      confirmLabel: t('import-connections.source.pathConfirm'),
    });
  }
  if (file) await wizard.choose(chosen, file);
}

function onOpenChange(open: boolean): void {
  if (!open) emit('close');
}
</script>

<template>
  <CommonDialog :open="true" @update:open="onOpenChange">
    <CommonDialogContent
      :show-close-button="false"
      class="flex max-h-[85vh] flex-col gap-3 sm:max-w-2xl"
      data-testid="import-connections.wizard"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('import-connections.title') }}</CommonDialogTitle>
        <CommonDialogDescription data-testid="import-connections.step">
          {{
            t('import-connections.stepOf', {
              step: STEP_NUMBER[step],
              title: t(`import-connections.steps.${step}`),
            })
          }}
        </CommonDialogDescription>
      </CommonDialogHeader>

      <CommonAlert v-if="error" variant="destructive" data-testid="import-connections.error">
        <CommonAlertDescription>{{ error }}</CommonAlertDescription>
      </CommonAlert>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <div v-if="busy" class="text-muted-foreground flex items-center gap-2 text-sm">
          <CommonSpinner /> {{ t('import-connections.loading') }}
        </div>
        <SourceStep
          v-else-if="step === 'source'"
          :wizard="wizard"
          @choose="(s) => wizard.choose(s)"
          @choose-file="chooseFile"
        />
        <CandidatesStep v-else-if="step === 'candidates'" :wizard="wizard" :source-name="sourceName" />
        <PasswordsStep v-else-if="step === 'passwords'" :wizard="wizard" :source-name="sourceName" />
        <GroupStep v-else-if="step === 'group'" :wizard="wizard" :source-name="sourceName" :groups="groups" />
        <SummaryStep v-else :wizard="wizard" />
      </div>

      <CommonDialogFooter>
        <template v-if="step === 'summary'">
          <CommonButton variant="default" data-testid="import-connections.done" @click="emit('close')">
            {{ t('import-connections.done') }}
          </CommonButton>
        </template>
        <template v-else>
          <p
            v-if="nextBlocked"
            class="text-muted-foreground self-center text-xs sm:mr-auto"
            data-testid="import-connections.next.reason"
          >
            {{ nextBlocked }}
          </p>
          <CommonButton variant="secondary" data-testid="import-connections.cancel" @click="emit('close')">
            {{ t('import-connections.cancel') }}
          </CommonButton>
          <CommonButton
            v-if="step !== 'source'"
            variant="outline"
            :disabled="busy"
            data-testid="import-connections.back"
            @click="wizard.back()"
          >
            {{ t('import-connections.back') }}
          </CommonButton>
          <CommonButton
            v-if="step === 'candidates' || step === 'passwords'"
            variant="default"
            :disabled="busy || !canContinue"
            data-testid="import-connections.next"
            @click="wizard.next()"
          >
            {{ t('import-connections.next') }}
          </CommonButton>
          <CommonButton
            v-if="step === 'group'"
            variant="default"
            :disabled="busy"
            data-testid="import-connections.import"
            @click="wizard.runImport()"
          >
            {{ t('import-connections.import') }}
          </CommonButton>
        </template>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
