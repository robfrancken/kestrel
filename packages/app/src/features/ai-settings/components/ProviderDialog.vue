<script setup lang="ts">
import { toSuiteError, type AiProvider, type AiProviderDraft, type AiProviderKind } from '@suite/contracts';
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
import { computed, shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { useShell } from '#app/shell/use-shell';
import type { AiSettings } from '../composables/ai-settings';
import { PRESETS, suggestedModel, type PresetId } from '../composables/providers';

// Adding or editing a provider (WP 5.16 plan §3.8 item 2, §3.1.3). The key is write-only: its field is never filled
// in, the key goes to the core once on Save or Save and test and the field is cleared; a saved key shows as "A key is
// saved." with Replace and Delete saved key…, which asks first. Save and test saves first (the core tests what it
// holds) and lists the models; an empty model then takes the suggested one. Saving a changed base URL deletes the
// saved key in the core, so either save asks first (UI clarity audit items 29–30). The model is free text with the
// listed ones offered.
const props = defineProps<{
  request: { provider: AiProvider } | { preset: PresetId } | null;
  enabled: boolean;
  settings: AiSettings;
}>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const shell = useShell();

/** The provider as the core last saved it; null until the first save of a new one. */
const current = shallowRef<AiProvider | null>(null);
const kind = shallowRef<AiProviderKind>('openaiCompatible');
const name = shallowRef('');
const baseUrl = shallowRef('');
const model = shallowRef('');
const key = shallowRef('');
const replacing = shallowRef(false);
const error = shallowRef<string | null>(null);
const tested = shallowRef<{ models: string[] } | { error: string } | null>(null);
const models = shallowRef<string[]>([]);
/** What runs now; the dialog's buttons wait for it. */
const busy = shallowRef<'saving' | 'testing' | 'removingKey' | null>(null);

watch(
  () => props.request,
  (request) => {
    const preset = request && 'preset' in request ? PRESETS.find((p) => p.id === request.preset) : undefined;
    const provider = request && 'provider' in request ? request.provider : null;
    current.value = provider;
    kind.value = provider?.kind ?? preset?.kind ?? 'openaiCompatible';
    name.value =
      provider?.name ?? (preset && preset.id !== 'other' ? t(`ai-settings.preset.${preset.id}.name`) : '');
    baseUrl.value = provider?.baseUrl ?? preset?.baseUrl ?? '';
    model.value = provider?.model ?? '';
    key.value = '';
    replacing.value = false;
    error.value = null;
    tested.value = null;
    models.value = [];
    // Offer the models an existing provider lists; the core answers only while AI is on.
    if (provider && props.enabled)
      props.settings
        .models(provider.id)
        .then((listed) => (models.value = listed))
        .catch(() => undefined);
  },
  { immediate: true },
);

const showKey = computed(() => current.value?.hasKey !== true || replacing.value);
const keyCleared = computed(
  () => current.value?.hasKey === true && baseUrl.value.trim().replace(/\/$/, '') !== current.value.baseUrl,
);
/** What runs now, as the reason the buttons that wait for it are off; null while nothing runs. */
const busyReason = computed((): string | null =>
  busy.value === null ? null : t(`ai-settings.dialog.busy.${busy.value}`),
);
/** Save's reason when it's off (UI clarity, pass 2), the first that applies; null while it's on. */
const saveBlocked = computed((): string | null => {
  if (busyReason.value !== null) return busyReason.value;
  if (name.value.trim() === '') return t('ai-settings.dialog.nameNeeded');
  return baseUrl.value.trim() === '' ? t('ai-settings.dialog.baseUrlNeeded') : null;
});
/** Test's reason: AI must be on, then Save's reasons, since Test saves first. */
const testBlocked = computed((): string | null =>
  props.enabled ? saveBlocked.value : t('ai-settings.dialog.testOff'),
);

function draft(): AiProviderDraft {
  return {
    ...(current.value ? { id: current.value.id } : {}),
    kind: kind.value,
    name: name.value.trim(),
    baseUrl: baseUrl.value.trim(),
    model: model.value.trim(),
  };
}

/**
 * Saves the fields, and the key when one was typed; once the core holds it, the field is emptied. Resolves null when
 * the user keeps the saved key a changed base URL would delete.
 */
async function persist(): Promise<AiProvider | null> {
  const typed = showKey.value && key.value !== '' ? key.value : null;
  if (
    keyCleared.value &&
    typed === null &&
    !(await shell.dialogs.confirm({
      title: t('ai-settings.dialog.keyClearedTitle'),
      message: t('ai-settings.dialog.keyClearedMessage', {
        name: visibleControls(current.value?.name ?? ''),
      }),
      confirmLabel: t('ai-settings.dialog.keyClearedConfirm'),
      destructive: true,
    }))
  )
    return null;
  const saved = await props.settings.saveProvider(draft(), typed);
  key.value = '';
  current.value = saved;
  replacing.value = false;
  error.value = null;
  return saved;
}

async function run(what: NonNullable<typeof busy.value>, action: () => Promise<void>): Promise<void> {
  if (busy.value !== null) return;
  busy.value = what;
  try {
    await action();
  } catch (cause) {
    error.value = toSuiteError(cause).message;
  } finally {
    busy.value = null;
  }
}

const save = (): Promise<void> =>
  run('saving', async () => {
    if (await persist()) emit('close');
  });

const test = (): Promise<void> =>
  run('testing', async () => {
    tested.value = null;
    const saved = await persist();
    if (!saved) return;
    const result = await props.settings.testProvider(saved.id);
    if (!result.ok) {
      tested.value = { error: result.error.message };
      return;
    }
    models.value = result.models;
    tested.value = { models: result.models };
    if (model.value.trim() === '') model.value = suggestedModel(result.models);
  });

const removeKey = (): Promise<void> =>
  run('removingKey', async () => {
    const provider = current.value;
    if (
      !provider ||
      !(await shell.dialogs.confirm({
        title: t('ai-settings.dialog.removeKeyTitle', { name: visibleControls(provider.name) }),
        message: t('ai-settings.dialog.removeKeyMessage'),
        confirmLabel: t('ai-settings.dialog.removeKeyConfirm'),
        destructive: true,
      }))
    )
      return;
    current.value = await props.settings.setKey(provider.id, null);
  });

const testedText = computed(() => {
  const result = tested.value;
  if (result === null || !('models' in result)) return '';
  if (result.models.length === 0) return t('ai-settings.dialog.noModels');
  return result.models.length === 1
    ? t('ai-settings.dialog.modelsOne')
    : t('ai-settings.dialog.models', { count: result.models.length });
});

const id = `ai-provider-${useId()}`;
</script>

<template>
  <CommonDialog :open="request !== null" @update:open="(open: boolean) => !open && emit('close')">
    <CommonDialogContent v-if="request" class="sm:max-w-lg" data-testid="ai-settings.provider.dialog">
      <CommonDialogHeader class="min-w-0">
        <CommonDialogTitle>{{
          current
            ? t('ai-settings.dialog.editTitle', { name: visibleControls(current.name) })
            : t('ai-settings.dialog.addTitle')
        }}</CommonDialogTitle>
        <CommonDialogDescription data-testid="ai-settings.provider.kind">{{
          t(`ai-settings.dialog.kind.${kind}`)
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="flex min-w-0 flex-col gap-4" @submit.prevent="save()">
        <div class="grid gap-1.5">
          <CommonLabel :for="`${id}-name`">{{ t('ai-settings.dialog.name') }}</CommonLabel>
          <CommonInput
            :id="`${id}-name`"
            v-model="name"
            size="form"
            maxlength="64"
            autocomplete="off"
            data-testid="ai-settings.provider.name"
          />
        </div>
        <div class="grid gap-1.5">
          <CommonLabel :for="`${id}-base`">{{ t('ai-settings.dialog.baseUrl') }}</CommonLabel>
          <CommonInput
            :id="`${id}-base`"
            v-model="baseUrl"
            size="form"
            type="url"
            autocomplete="off"
            spellcheck="false"
            :aria-describedby="`${id}-base-hint`"
            data-testid="ai-settings.provider.baseUrl"
          />
          <p :id="`${id}-base-hint`" class="text-text-2 text-xs">{{ t('ai-settings.dialog.baseUrlHint') }}</p>
        </div>
        <div class="grid gap-1.5">
          <CommonLabel :for="`${id}-model`">{{ t('ai-settings.dialog.model') }}</CommonLabel>
          <!-- A native list of suggestions: any typed name is kept, as the core takes any model name. -->
          <CommonInput
            :id="`${id}-model`"
            v-model="model"
            size="form"
            :list="`${id}-models`"
            maxlength="200"
            autocomplete="off"
            spellcheck="false"
            :aria-describedby="`${id}-model-hint`"
            data-testid="ai-settings.provider.model"
          />
          <datalist :id="`${id}-models`" :aria-label="t('ai-settings.dialog.modelList')">
            <option v-for="listed in models" :key="listed" :value="listed" />
          </datalist>
          <p :id="`${id}-model-hint`" class="text-text-2 text-xs">{{ t('ai-settings.dialog.modelHint') }}</p>
        </div>
        <div class="grid gap-1.5">
          <template v-if="showKey">
            <CommonLabel :for="`${id}-key`">{{ t('ai-settings.dialog.key') }}</CommonLabel>
            <CommonInput
              :id="`${id}-key`"
              v-model="key"
              size="form"
              type="password"
              autocomplete="off"
              spellcheck="false"
              :aria-describedby="`${id}-key-hint`"
              data-testid="ai-settings.provider.key"
            />
            <p :id="`${id}-key-hint`" class="text-text-2 text-xs">
              {{ t('ai-settings.dialog.keyHint') }}
              <template v-if="kind === 'openaiCompatible'">{{
                t('ai-settings.dialog.keyOptional')
              }}</template>
            </p>
          </template>
          <template v-else>
            <span class="text-text text-sm font-medium">{{ t('ai-settings.dialog.key') }}</span>
            <div class="flex flex-wrap items-center gap-2" data-testid="ai-settings.provider.key.saved">
              <span class="text-text-2 text-sm">{{ t('ai-settings.dialog.keySaved') }}</span>
              <CommonButton
                size="sm"
                variant="outline"
                type="button"
                data-testid="ai-settings.provider.key.replace"
                @click="replacing = true"
                >{{ t('ai-settings.dialog.replaceKey') }}</CommonButton
              >
              <CommonButton
                size="sm"
                variant="outline"
                type="button"
                :disabled-reason="busyReason"
                data-testid="ai-settings.provider.key.remove"
                @click="removeKey()"
                >{{ t('ai-settings.dialog.removeKey') }}</CommonButton
              >
            </div>
          </template>
          <p
            v-if="keyCleared"
            class="text-warning text-xs"
            role="note"
            data-testid="ai-settings.provider.keyCleared"
          >
            {{ t('ai-settings.dialog.keyCleared') }}
          </p>
        </div>
        <div class="flex flex-col items-start gap-1.5">
          <p :id="`${id}-test-hint`" class="text-text-2 text-xs" data-testid="ai-settings.provider.test.hint">
            {{ t('ai-settings.dialog.testHint') }}
          </p>
          <p v-if="!enabled" class="text-text-2 text-xs" data-testid="ai-settings.provider.test.off">
            {{ t('ai-settings.dialog.testOff') }}
          </p>
          <p
            v-if="testedText"
            class="text-text-2 text-sm"
            role="status"
            data-testid="ai-settings.provider.test.models"
          >
            {{ testedText }}
          </p>
          <p
            v-if="tested && 'error' in tested"
            class="text-destructive text-sm break-words"
            role="alert"
            data-testid="ai-settings.provider.test.error"
          >
            {{ tested.error }}
          </p>
        </div>
        <p
          v-if="error"
          class="text-destructive text-sm break-words"
          role="alert"
          data-testid="ai-settings.provider.error"
        >
          {{ error }}
        </p>
        <CommonDialogFooter class="items-center">
          <p
            v-if="saveBlocked"
            class="text-text-2 me-auto text-xs"
            data-testid="ai-settings.provider.saveBlocked"
          >
            {{ saveBlocked }}
          </p>
          <CommonButton
            variant="outline"
            type="button"
            :disabled-reason="testBlocked"
            :aria-describedby="`${id}-test-hint`"
            data-testid="ai-settings.provider.test"
            @click="test()"
            >{{ t('ai-settings.dialog.test') }}</CommonButton
          >
          <CommonButton
            variant="secondary"
            type="button"
            data-testid="ai-settings.provider.cancel"
            @click="emit('close')"
            >{{ t('ai-settings.dialog.cancel') }}</CommonButton
          >
          <CommonButton
            type="submit"
            :disabled-reason="saveBlocked"
            data-testid="ai-settings.provider.save"
            >{{ t('ai-settings.dialog.save') }}</CommonButton
          >
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>
