<script setup lang="ts">
import {
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
  CommonRadioGroup,
  CommonRadioGroupItem,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useShell } from '#app/shell/use-shell';
import { useWorkbenchUiStore } from '../stores/ui';

// The connection picker (query-lens design §4.2): which connection a captured query opens on in the database applet.
// It lists the environment's several linked connections, or saved connections of a fitting engine and why there's no
// link to use. Each row shows its connection's environment tag. A ticked Link to <Project> · <environment> links the
// choice before the hand-off goes on; it starts ticked only when the connection's tag is the environment's, and with a
// warning naming both otherwise, so one Continue can't quietly link a production database to a local environment
// (amended after the #94 review). With nothing to list it says so and offers the database applet's New connection.
const NEW_CONNECTION = 'connections.new';
const { t } = useI18n();
const shell = useShell();
const ui = useWorkbenchUiStore();

const request = computed(() => ui.connectionPicker?.request ?? null);
const chosen = shallowRef('');
const link = shallowRef(false);
const selected = computed(() => request.value?.options.find((o) => o.connectionId === chosen.value) ?? null);
/** The chosen connection's tag isn't the environment's: linking it is the user's explicit choice. */
const mismatch = computed(() => {
  const linkTo = request.value?.linkTo;
  return linkTo && selected.value && selected.value.environment !== linkTo.tag
    ? { connection: selected.value.environment, environment: linkTo.tag }
    : null;
});
watch(request, (shown) => {
  chosen.value = shown?.options[0]?.connectionId ?? '';
});
// Each choice starts from its own default: ticked when the tags match.
watch([request, chosen], () => {
  link.value = request.value?.linkTo != null && selected.value !== null && mismatch.value === null;
});

const title = computed(() =>
  request.value?.reason === null ? t('code.picker.titleMenu') : t('code.picker.title'),
);
const explanation = computed(() => {
  const shown = request.value;
  if (!shown) return '';
  const params = { driver: shown.driver, environment: shown.environment ?? '' };
  return t(`code.picker.reason.${shown.reason ?? 'menu'}`, params);
});

function answer(pick: { connectionId: string; link: boolean } | null): void {
  ui.connectionPicker?.resolve(pick);
}

function choose(): void {
  if (chosen.value === '') return;
  answer({ connectionId: chosen.value, link: request.value?.linkTo !== null && link.value });
}

function newConnection(): void {
  answer(null);
  void shell.commands.execute(NEW_CONNECTION).catch(() => undefined);
}
</script>

<template>
  <CommonDialog :open="request !== null" @update:open="(open: boolean) => !open && answer(null)">
    <CommonDialogContent class="sm:max-w-md" data-testid="code.picker">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ title }}</CommonDialogTitle>
        <CommonDialogDescription data-testid="code.picker.reason">{{ explanation }}</CommonDialogDescription>
      </CommonDialogHeader>
      <template v-if="request">
        <div v-if="request.options.length === 0" class="grid gap-2 text-sm" data-testid="code.picker.empty">
          <p class="text-text-2">{{ t('code.picker.empty', { driver: request.driver }) }}</p>
          <CommonButton
            v-if="shell.commands.exists(NEW_CONNECTION)"
            variant="outline"
            size="sm"
            class="justify-self-start"
            data-testid="code.picker.newConnection"
            @click="newConnection"
            >{{ t('code.picker.newConnection') }}</CommonButton
          >
        </div>
        <CommonRadioGroup
          v-else
          v-model="chosen"
          class="grid max-h-72 gap-1 overflow-y-auto"
          :aria-label="t('code.picker.label')"
        >
          <div
            v-for="option in request.options"
            :key="option.connectionId"
            class="flex items-start gap-2 rounded-sm px-1 py-1"
          >
            <CommonRadioGroupItem
              :id="`code-picker-${option.connectionId}`"
              :value="option.connectionId"
              class="mt-0.5"
              :data-testid="`code.picker.option.${option.connectionId}`"
            />
            <CommonLabel
              :for="`code-picker-${option.connectionId}`"
              class="grid min-w-0 flex-1 gap-0.5 font-normal"
            >
              <span class="text-text truncate">{{ option.name }}</span>
              <span class="text-text-3 truncate font-mono text-xs">{{
                option.file ?? option.database ?? t('code.picker.noDatabase')
              }}</span>
              <span v-if="option.matchesDatabase" class="text-text-2 text-xs">{{
                t('code.picker.matches')
              }}</span>
            </CommonLabel>
            <EnvironmentBadge :environment="option.environment" class="shrink-0" />
          </div>
        </CommonRadioGroup>
        <div v-if="request.linkTo && request.options.length > 0" class="flex items-center gap-2 text-sm">
          <CommonCheckbox
            id="code-picker-link"
            :model-value="link"
            data-testid="code.picker.link"
            @update:model-value="(value) => (link = value === true)"
          />
          <CommonLabel for="code-picker-link" class="font-normal">{{
            t('code.picker.link', {
              project: request.linkTo.project,
              environment: request.linkTo.environment,
            })
          }}</CommonLabel>
        </div>
        <p
          v-if="request.linkTo && mismatch"
          class="bg-warning-soft text-text rounded-sm px-2 py-1.5 text-xs"
          role="status"
          data-testid="code.picker.tagWarning"
        >
          {{
            t('code.picker.tagMismatch', {
              connection: t(`shell.environment.${mismatch.connection}`),
              environment: request.linkTo.environment,
              tag: t(`shell.environment.${mismatch.environment}`),
            })
          }}
        </p>
      </template>
      <CommonDialogFooter>
        <CommonButton variant="outline" data-testid="code.picker.cancel" @click="answer(null)">{{
          t('code.picker.cancel')
        }}</CommonButton>
        <CommonButton
          v-if="request && request.options.length > 0"
          :disabled="chosen === ''"
          :title="chosen === '' ? t('code.why.chooseConnection') : undefined"
          data-testid="code.picker.continue"
          @click="choose"
          >{{ t('code.picker.continue') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
