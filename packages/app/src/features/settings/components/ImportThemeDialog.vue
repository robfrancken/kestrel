<script setup lang="ts">
import { isSuiteError } from '@suite/contracts';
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
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell, useShellInternal } from '#app/shell/use-shell';
import { describeThemeError, themeFileName, type ImportDraft } from '../composables/theme-actions';
import ThemeProblems from './ThemeProblems.vue';
import ThemeSwatch from './ThemeSwatch.vue';

// The import preview (theming design §5): the converted theme drawn as a card, its problems, its name and file name.
// Save writes it (asking before it replaces a file) and picks it for its kind; Cancel discards it.
const props = defineProps<{ draft: ImportDraft }>();
const emit = defineEmits<{ close: [] }>();
const { core, toasts } = useShell();
const internal = useShellInternal();
const { t } = useI18n();

const result = shallowRef(props.draft.result);
const name = ref(result.value.file.name);
const fileName = ref(result.value.fileName);
/** The file a save would replace, once the core said it exists. */
const existing = ref<string | null>(null);
const error = ref<string | null>(null);
/** What runs now; the dialog's controls wait for it, and the footer says what it is (UI clarity, pass 2). */
const busy = ref<'converting' | 'saving' | null>(null);
const busyReason = computed((): string | null =>
  busy.value === null ? null : t(`settings.themes.importDialog.${busy.value}`),
);

watch([name, fileName], () => (existing.value = null));

async function pick(event: Event): Promise<void> {
  const index = Number((event.target as HTMLSelectElement).value);
  if (busy.value !== null) return;
  busy.value = 'converting';
  try {
    result.value = await core.themes.import({ path: props.draft.path, pick: index });
    name.value = result.value.file.name;
    fileName.value = result.value.fileName;
    error.value = null;
  } catch (cause) {
    error.value = describeThemeError(cause, t);
  } finally {
    busy.value = null;
  }
}

async function save(overwrite: boolean): Promise<void> {
  if (busy.value !== null) return;
  busy.value = 'saving';
  error.value = null;
  try {
    const summary = await core.themes.save({
      theme: { ...result.value.file, name: name.value.trim() || result.value.file.name },
      fileName: fileName.value.trim() || result.value.fileName,
      overwrite,
    });
    await internal.settings.set(
      summary.kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme',
      summary.id,
    );
    toasts.show({ kind: 'success', title: t('settings.themes.importDialog.saved', { name: summary.name }) });
    emit('close');
  } catch (cause) {
    const id = isSuiteError(cause) && cause.code === 'THEME_EXISTS' ? cause.data?.['id'] : undefined;
    if (typeof id === 'string') existing.value = themeFileName(id);
    else error.value = describeThemeError(cause, t);
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && emit('close')">
    <CommonDialogContent class="sm:max-w-lg" data-testid="settings.themes.importDialog">
      <CommonDialogHeader>
        <CommonDialogTitle class="text-title">{{
          t('settings.themes.importDialog.title')
        }}</CommonDialogTitle>
        <CommonDialogDescription class="text-text-2">{{
          t('settings.themes.importDialog.description')
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div class="flex gap-4">
        <div class="flex w-40 shrink-0 flex-col gap-1">
          <ThemeSwatch :theme="result.theme" />
          <span class="truncate text-sm">{{ name || result.file.name }}</span>
        </div>
        <div class="flex min-w-0 flex-1 flex-col gap-3">
          <div v-if="result.choices.length > 1" class="flex flex-col gap-1">
            <CommonLabel for="settings-theme-import-pick">{{
              t('settings.themes.importDialog.pick')
            }}</CommonLabel>
            <CommonNativeSelect
              id="settings-theme-import-pick"
              size="form"
              :model-value="String(result.picked)"
              :disabled="busy !== null"
              data-testid="settings.themes.importDialog.pick"
              @change="pick($event).catch(() => undefined)"
            >
              <CommonNativeSelectOption
                v-for="choice in result.choices"
                :key="choice.index"
                :value="String(choice.index)"
                >{{ choice.label }}</CommonNativeSelectOption
              >
            </CommonNativeSelect>
          </div>
          <div class="flex flex-col gap-1">
            <CommonLabel for="settings-theme-import-name">{{
              t('settings.themes.importDialog.name')
            }}</CommonLabel>
            <CommonInput
              id="settings-theme-import-name"
              v-model="name"
              size="form"
              maxlength="64"
              data-testid="settings.themes.importDialog.name"
            />
          </div>
          <div class="flex flex-col gap-1">
            <CommonLabel for="settings-theme-import-file">{{
              t('settings.themes.importDialog.fileName')
            }}</CommonLabel>
            <CommonInput
              id="settings-theme-import-file"
              v-model="fileName"
              size="form"
              maxlength="64"
              data-testid="settings.themes.importDialog.fileName"
            />
          </div>
        </div>
      </div>
      <div class="flex flex-col gap-1">
        <span class="text-sm font-medium">{{ t('settings.themes.importDialog.problems') }}</span>
        <ThemeProblems
          v-if="result.problems.length > 0"
          :problems="result.problems"
          testid="settings.themes.importDialog.problemList"
        />
        <p v-else class="text-text-2 text-xs">{{ t('settings.themes.importDialog.noProblems') }}</p>
      </div>
      <p v-if="existing" role="alert" class="bg-warning-soft text-warning rounded-md p-2 text-sm">
        {{ t('settings.themes.importDialog.exists', { file: existing }) }}
      </p>
      <p v-if="error" role="alert" class="bg-danger-soft text-danger rounded-md p-2 text-sm">{{ error }}</p>
      <CommonDialogFooter class="items-center">
        <p
          v-if="busyReason"
          class="text-text-2 me-auto text-xs"
          data-testid="settings.themes.importDialog.busy"
        >
          {{ busyReason }}
        </p>
        <CommonButton
          variant="secondary"
          data-testid="settings.themes.importDialog.cancel"
          @click="emit('close')"
        >
          {{ t('settings.themes.importDialog.cancel') }}
        </CommonButton>
        <CommonButton
          v-if="existing"
          variant="destructive"
          :disabled-reason="busyReason"
          data-testid="settings.themes.importDialog.replace"
          @click="save(true)"
        >
          {{ t('settings.themes.importDialog.replace') }}
        </CommonButton>
        <CommonButton
          v-else
          variant="default"
          :disabled-reason="busyReason"
          data-testid="settings.themes.importDialog.save"
          @click="save(false)"
        >
          {{ t('settings.themes.importDialog.save') }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
