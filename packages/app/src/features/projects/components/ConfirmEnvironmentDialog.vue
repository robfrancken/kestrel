<script setup lang="ts">
import type { PromptRequest } from '@suite/contracts';
import { ShieldAlert } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonIconTile,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { appletLabel } from '../composables/labels';

// Environment protection (suite integration §4.3) and the safety ladder (suite principles §4.4): the core asks before a
// risky action in a protected environment (UI design pass v2, board OrbConfirm): a shield tile, red in production, the
// question and the environment's badge; Escape, closing it and Cancel all decline. A typed rung's field counts what is
// typed against the name ("7/10"), and its button stays off until they match. The ladder's fields add the summary (plain text), where the rung came from, what was previewed and,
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
/** How much of the name is typed, as the field's counter shows it ("7/10"). */
const counter = computed(() =>
  props.request.typed ? `${typed.value.trim().length}/${props.request.typed.expected.length}` : '',
);
/** The tile's tone: red in production, amber in any other protected environment. */
const tone = computed(() => (props.request.environment.tag === 'production' ? 'danger' : 'warning'));
/**
 * The confirming button: the soft destructive one, but neutral for an action the core named in words (no risk class,
 * as a share's prompt is: hunt 7 S4) outside production.
 */
const runVariant = computed(() =>
  props.request.riskClass === undefined && props.request.environment.tag !== 'production'
    ? 'default'
    : 'destructive',
);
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

// A preview is at most 15 minutes old: whole minutes are enough. When it previewed what the summary block already
// shows, the line gives only its age, so the sentence isn't shown twice.
const previewLine = computed(() => {
  const { preview, summary } = props.request;
  if (!preview) return null;
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(preview.registeredAt)) / 60_000));
  const age = t('projects.confirm.previewAge', { count: minutes }, minutes);
  return preview.summary === summary
    ? t('projects.confirm.previewSame', { age })
    : t('projects.confirm.preview', { age, summary: preview.summary });
});

function run(): void {
  if (!canRun.value) return;
  if (props.request.typed === undefined) emit('answer', true);
  else emit('answer', true, typed.value.trim());
}
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && emit('answer', false)">
    <CommonDialogContent class="sm:max-w-[540px]" data-testid="projects.confirm">
      <CommonDialogHeader class="flex-row items-start gap-3 text-left">
        <CommonIconTile :size="40" :tone="tone"><ShieldAlert aria-hidden="true" /></CommonIconTile>
        <div class="grid min-w-0 gap-1.5">
          <CommonDialogTitle>{{ t('projects.confirm.title', { action: title }) }}</CommonDialogTitle>
          <p class="flex flex-wrap items-center gap-1.5 text-sm" data-testid="projects.confirm.environment">
            <EnvironmentBadge :environment="request.environment.tag" :label="request.environment.name" />
          </p>
          <CommonDialogDescription class="text-text-2">{{
            t('projects.confirm.message', { applet: appletLabel(request.applet, t), target: request.target })
          }}</CommonDialogDescription>
        </div>
      </CommonDialogHeader>
      <pre
        v-if="request.summary !== undefined"
        class="bg-surface-1 border-line max-h-48 overflow-auto rounded-xl border p-2 text-xs whitespace-pre-wrap"
        data-testid="projects.confirm.summary"
        >{{ request.summary }}</pre>
      <p v-if="previewLine" class="text-sm" data-testid="projects.confirm.preview">
        {{ previewLine }}
      </p>
      <p v-if="source" class="text-text-2 text-xs" data-testid="projects.confirm.source">
        {{ source }}
      </p>
      <div v-if="request.typed" class="grid gap-1.5">
        <p class="text-text-2 text-sm" data-testid="projects.confirm.typedExplanation">
          {{ t('projects.confirm.typedExplanation', { expected: request.typed.expected }) }}
        </p>
        <CommonLabel for="projects-confirm-typed" class="sr-only">{{
          t('projects.confirm.typedLabel')
        }}</CommonLabel>
        <div class="relative">
          <CommonInput
            id="projects-confirm-typed"
            v-model="typed"
            size="form"
            autocomplete="off"
            spellcheck="false"
            class="pr-14 font-mono"
            :placeholder="request.typed.expected"
            :aria-invalid="typed.trim() !== '' && !canRun ? true : undefined"
            aria-describedby="projects-confirm-counter"
            data-testid="projects.confirm.typed"
            @keydown.enter.prevent="run()"
          />
          <span
            id="projects-confirm-counter"
            class="text-text-3 pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 font-mono text-xs tabular-nums"
            data-testid="projects.confirm.counter"
            >{{ counter }}</span
          >
        </div>
      </div>
      <CommonDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="projects.confirm.cancel"
          @click="emit('answer', false)"
          >{{ t('projects.confirm.cancel') }}</CommonButton
        >
        <CommonButton
          :variant="runVariant"
          :disabled="!canRun"
          data-testid="projects.confirm.run"
          @click="run()"
          >{{ confirmLabel }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
