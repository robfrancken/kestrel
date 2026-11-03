<script setup lang="ts">
import type { PromptRequest } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { appletLabel } from '../composables/labels';

// Environment protection (suite integration §4.3) and the safety ladder (suite principles §4.4): the core asks before a
// risky action in a protected environment. The dialog wears the environment's colour; Escape, closing it and Cancel
// all decline. The ladder's fields add the summary (plain text), where the rung came from, what was previewed and,
// for the typed rung, a field that must match; a prompt without them renders as a plain confirm.
const props = defineProps<{ request: Extract<PromptRequest, { kind: 'confirm' }> }>();
const emit = defineEmits<{ answer: [confirmed: boolean, typedText?: string] }>();
const { t } = useI18n();

// A ladder prompt's summary is facts for the <pre> (the code level's id, the first code line), so its title names the
// risk class as the ladder does; a plain confirm's action is already a phrase.
const title = computed(() => {
  const { riskClass, action } = props.request;
  return riskClass ? t(`shell.riskClass.${riskClass}`) : action;
});

// The button names what it does (UI clarity audit 2, item 15): the risk class's verb, or a plain confirm's action.
const confirmLabel = computed(() => {
  const { riskClass, action } = props.request;
  return riskClass ? t(`projects.confirm.button.${riskClass}`) : action;
});

const typed = shallowRef('');
const canRun = computed(
  () => props.request.typed === undefined || typed.value.trim() === props.request.typed.expected,
);

const source = computed(() => {
  const { rungSource, team, environment } = props.request;
  if (rungSource === 'team' && team) return t('projects.confirm.source.team', { project: team.projectName });
  if (rungSource === 'personal') return t('projects.confirm.source.personal');
  // Deploy WP 15.8: an unmet required release gate raised the rung.
  if (rungSource === 'gate') return t('projects.confirm.source.gate');
  if (rungSource === 'default')
    return t('projects.confirm.source.default', { environment: t(`shell.environment.${environment.tag}`) });
  return null;
});

// A preview is at most 15 minutes old: whole minutes are enough.
const previewAge = computed(() => {
  const preview = props.request.preview;
  if (!preview) return null;
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(preview.registeredAt)) / 60_000));
  return t('projects.confirm.previewAge', { count: minutes }, minutes);
});

function run(): void {
  if (!canRun.value) return;
  if (props.request.typed === undefined) emit('answer', true);
  else emit('answer', true, typed.value.trim());
}
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && emit('answer', false)">
    <CommonDialogContent
      class="border-t-4 sm:max-w-md"
      :style="{ borderTopColor: `var(--env-${request.environment.tag})` }"
      data-testid="projects.confirm"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('projects.confirm.title', { action: title }) }}</CommonDialogTitle>
        <CommonDialogDescription class="text-text-2">{{
          t('projects.confirm.message', { applet: appletLabel(request.applet, t), target: request.target })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <p class="flex items-center gap-2 text-sm" data-testid="projects.confirm.environment">
        <span class="font-medium">{{ request.environment.name }}</span>
        <EnvironmentBadge :environment="request.environment.tag" />
      </p>
      <pre
        v-if="request.summary !== undefined"
        class="bg-surface-1 border-line max-h-48 overflow-auto rounded-xl border p-2 text-xs whitespace-pre-wrap"
        data-testid="projects.confirm.summary"
        >{{ request.summary }}</pre>
      <p v-if="request.preview" class="text-sm" data-testid="projects.confirm.preview">
        {{ t('projects.confirm.preview', { age: previewAge, summary: request.preview.summary }) }}
      </p>
      <p v-if="source" class="text-text-2 text-xs" data-testid="projects.confirm.source">
        {{ source }}
      </p>
      <div v-if="request.typed" class="grid gap-1.5">
        <p class="text-sm" data-testid="projects.confirm.typedExplanation">
          {{ t('projects.confirm.typedExplanation', { expected: request.typed.expected }) }}
        </p>
        <CommonLabel for="projects-confirm-typed">{{ t('projects.confirm.typedLabel') }}</CommonLabel>
        <CommonInput
          id="projects-confirm-typed"
          v-model="typed"
          autocomplete="off"
          spellcheck="false"
          :placeholder="request.typed.expected"
          data-testid="projects.confirm.typed"
          @keydown.enter.prevent="run()"
        />
      </div>
      <CommonDialogFooter>
        <CommonButton
          variant="outline"
          data-testid="projects.confirm.cancel"
          @click="emit('answer', false)"
          >{{ t('projects.confirm.cancel') }}</CommonButton
        >
        <CommonButton
          variant="destructive"
          :disabled="!canRun"
          data-testid="projects.confirm.run"
          @click="run()"
          >{{ confirmLabel }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
