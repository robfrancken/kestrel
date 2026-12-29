<script setup lang="ts">
import {
  SNIPPET_BODY_MAX,
  SNIPPET_DESCRIPTION_MAX,
  SNIPPET_NAME_MAX,
  SNIPPETS_MAX,
  SNIPPETS_TOTAL_BODY_MAX,
  toSuiteError,
  type Snippet,
} from '@suite/contracts';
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
  CommonTextarea,
} from '@suite/ui-kit';
import { computed, nextTick, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { draftErrors, type DraftError, type SnippetDraft, type UpsertError } from '../composables/library';
import type { SnippetStore } from '../stores/snippets';

// New snippet and Edit snippet (WP 5.13 plan §2.10): name, prefix, scope, description and body, checked against the
// contract's limits and the one-prefix-per-scope rule when Save is pressed. Enter in a one-line field or ⌘↩ anywhere
// saves; Escape cancels.
const props = defineProps<{
  snippet: Snippet | null;
  connectionId: string | null;
  connectionName: string;
  store: Pick<SnippetStore, 'save' | 'newId'>;
}>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();

type Field = keyof SnippetDraft;
const MAX: Record<DraftError | UpsertError, number | undefined> = {
  nameRequired: undefined,
  nameTooLong: SNIPPET_NAME_MAX,
  prefixInvalid: undefined,
  aboutTooLong: SNIPPET_DESCRIPTION_MAX,
  bodyRequired: undefined,
  bodyTooLong: SNIPPET_BODY_MAX,
  prefixTaken: undefined,
  full: SNIPPETS_MAX,
  tooLarge: SNIPPETS_TOTAL_BODY_MAX,
};
const FIELDS: Field[] = ['name', 'prefix', 'description', 'body'];

const draft = ref<SnippetDraft>({
  name: props.snippet?.name ?? '',
  prefix: props.snippet?.prefix ?? '',
  description: props.snippet?.description ?? '',
  body: props.snippet?.body ?? '',
});
const scope = ref<'global' | 'connection'>(props.snippet?.connectionId ? 'connection' : 'global');
const submitted = ref(false);
const rejected = ref<UpsertError | null>(null);
const failure = ref<string | null>(null);
const busy = ref(false);
// UI clarity: why Save is disabled, or null when it isn't.
const saveBlocked = computed(() => (busy.value ? t('snippets.dialog.saving') : null));

watch([() => draft.value.prefix, scope], () => {
  if (rejected.value === 'prefixTaken') rejected.value = null;
});

const errors = computed<Partial<Record<Field, DraftError | 'prefixTaken'>>>(() => {
  const found: Partial<Record<Field, DraftError | 'prefixTaken'>> = draftErrors(draft.value);
  if (!found.prefix && rejected.value === 'prefixTaken') found.prefix = 'prefixTaken';
  return found;
});
const shown = (field: Field): string | null => {
  const error = submitted.value ? errors.value[field] : undefined;
  return error ? t(`snippets.dialog.error.${error}`, { max: MAX[error] }) : null;
};
const general = computed(() => {
  if (failure.value) return t('snippets.dialog.failed', { message: failure.value });
  if (rejected.value === 'full' || rejected.value === 'tooLarge')
    return t(`snippets.dialog.error.${rejected.value}`, { max: MAX[rejected.value] });
  return null;
});

const bodyHelp = computed(() =>
  t('snippets.dialog.bodyHelp', {
    stop: '${1:placeholder}',
    named: '${name}',
    open: '\\{',
    close: '\\}',
    param: '${name}',
    escaped: '$\\{name\\}',
  }),
);

async function save(): Promise<void> {
  if (busy.value) return;
  submitted.value = true;
  failure.value = null;
  if (rejected.value !== 'prefixTaken') rejected.value = null;
  const invalid = FIELDS.find((field) => errors.value[field]);
  if (invalid) {
    await nextTick();
    document.querySelector<HTMLElement>(`[data-testid="snippets.dialog.${invalid}"]`)?.focus();
    return;
  }
  const { name, prefix, description, body } = draft.value;
  busy.value = true;
  try {
    rejected.value = await props.store.save({
      id: props.snippet?.id ?? props.store.newId(),
      name: name.trim(),
      prefix: prefix === '' ? null : prefix,
      description: description.trim(),
      body,
      connectionId: scope.value === 'connection' ? props.connectionId : null,
    });
    if (rejected.value === null) emit('close');
  } catch (cause) {
    failure.value = toSuiteError(cause).message;
  } finally {
    busy.value = false;
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    void save();
  }
}

function onOpenChange(open: boolean): void {
  if (!open) emit('close');
}

const invalid = (field: Field): 'true' | undefined => (shown(field) ? 'true' : undefined);
const describedBy = (field: Field, hint?: string): string | undefined =>
  [shown(field) ? `snippets-dialog-${field}-error` : null, hint].filter(Boolean).join(' ') || undefined;
</script>

<template>
  <CommonDialog :open="true" @update:open="onOpenChange">
    <CommonDialogContent :show-close-button="false" class="sm:max-w-lg" data-testid="snippets.dialog">
      <form class="flex flex-col gap-3" novalidate @submit.prevent="save" @keydown="onKeydown">
        <CommonDialogHeader>
          <CommonDialogTitle>
            {{ snippet ? t('snippets.dialog.editTitle') : t('snippets.dialog.newTitle') }}
          </CommonDialogTitle>
          <CommonDialogDescription>{{ t('snippets.dialog.description') }}</CommonDialogDescription>
        </CommonDialogHeader>
        <div class="flex flex-col gap-1.5">
          <CommonLabel for="snippets-dialog-name">{{ t('snippets.dialog.name') }}</CommonLabel>
          <CommonInput
            id="snippets-dialog-name"
            v-model="draft.name"
            size="form"
            autofocus
            :aria-invalid="invalid('name')"
            :aria-describedby="describedBy('name')"
            data-testid="snippets.dialog.name"
          />
          <p
            v-if="shown('name')"
            id="snippets-dialog-name-error"
            class="text-destructive text-xs"
            data-testid="snippets.dialog.error.name"
          >
            {{ shown('name') }}
          </p>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div class="flex flex-col gap-1.5">
            <CommonLabel for="snippets-dialog-prefix">{{ t('snippets.dialog.prefix') }}</CommonLabel>
            <CommonInput
              id="snippets-dialog-prefix"
              v-model="draft.prefix"
              size="form"
              class="font-mono"
              autocomplete="off"
              spellcheck="false"
              :aria-invalid="invalid('prefix')"
              :aria-describedby="describedBy('prefix', 'snippets-dialog-prefix-hint')"
              data-testid="snippets.dialog.prefix"
            />
          </div>
          <div class="flex flex-col gap-1.5">
            <CommonLabel for="snippets-dialog-scope">{{ t('snippets.dialog.scope') }}</CommonLabel>
            <CommonNativeSelect
              id="snippets-dialog-scope"
              v-model="scope"
              size="form"
              class="w-full"
              data-testid="snippets.dialog.scope"
            >
              <CommonNativeSelectOption value="global">{{
                t('snippets.dialog.scopeGlobal')
              }}</CommonNativeSelectOption>
              <CommonNativeSelectOption value="connection" :disabled="connectionId === null">
                {{ t('snippets.dialog.scopeConnection', { name: connectionName }) }}
              </CommonNativeSelectOption>
            </CommonNativeSelect>
          </div>
        </div>
        <p id="snippets-dialog-prefix-hint" class="text-text-2 -mt-1.5 text-xs">
          {{ t('snippets.dialog.prefixHint') }}
        </p>
        <p
          v-if="shown('prefix')"
          id="snippets-dialog-prefix-error"
          class="text-destructive -mt-1.5 text-xs"
          data-testid="snippets.dialog.error.prefix"
        >
          {{ shown('prefix') }}
        </p>
        <div class="flex flex-col gap-1.5">
          <CommonLabel for="snippets-dialog-description">{{ t('snippets.dialog.about') }}</CommonLabel>
          <CommonInput
            id="snippets-dialog-description"
            v-model="draft.description"
            size="form"
            :aria-invalid="invalid('description')"
            :aria-describedby="describedBy('description')"
            data-testid="snippets.dialog.description"
          />
          <p
            v-if="shown('description')"
            id="snippets-dialog-description-error"
            class="text-destructive text-xs"
            data-testid="snippets.dialog.error.description"
          >
            {{ shown('description') }}
          </p>
        </div>
        <div class="flex flex-col gap-1.5">
          <CommonLabel for="snippets-dialog-body">{{ t('snippets.dialog.body') }}</CommonLabel>
          <CommonTextarea
            id="snippets-dialog-body"
            v-model="draft.body"
            size="form"
            class="min-h-32 font-mono text-xs"
            rows="6"
            spellcheck="false"
            :aria-invalid="invalid('body')"
            :aria-describedby="describedBy('body', 'snippets-dialog-body-help')"
            data-testid="snippets.dialog.body"
          />
          <p id="snippets-dialog-body-help" class="text-text-2 text-xs">{{ bodyHelp }}</p>
          <p
            v-if="shown('body')"
            id="snippets-dialog-body-error"
            class="text-destructive text-xs"
            data-testid="snippets.dialog.error.body"
          >
            {{ shown('body') }}
          </p>
        </div>
        <p v-if="general" class="text-destructive text-sm" role="alert" data-testid="snippets.dialog.error">
          {{ general }}
        </p>
        <CommonDialogFooter>
          <p
            v-if="saveBlocked"
            class="text-muted-foreground self-center text-xs sm:mr-auto"
            data-testid="snippets.dialog.disabledReason"
          >
            {{ saveBlocked }}
          </p>
          <CommonButton
            type="button"
            variant="secondary"
            data-testid="snippets.dialog.cancel"
            @click="emit('close')"
          >
            {{ t('snippets.dialog.cancel') }}
          </CommonButton>
          <CommonButton type="submit" :disabled-reason="saveBlocked" data-testid="snippets.dialog.save">
            {{ t('snippets.dialog.save') }}
          </CommonButton>
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>
