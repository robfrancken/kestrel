<script setup lang="ts">
import type { ConnectionFieldSpec } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { ChevronDown, ChevronRight } from '@lucide/vue';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  fieldValue,
  setFieldValue,
  useConnectionDraftStore,
} from '#app/applets/database/features/connections/stores/draft';
import { looksLikeUrl } from '#app/applets/database/features/connections/composables/url-paste';
import catalog from '#app/applets/database/features/connections/locales/en.json';
import FileInput from '#app/shared/components/FileInput.vue';
import SecretField from './SecretField.vue';

// The engine's own fields, rendered from DriverInfo.fields: main ones, then an "Advanced" group (WP 1.11 scope item
// 2). The password field is a secret and has its own section. WP 5.19: cloud sign-in replaces the password with a token,
// so while one is chosen the field gives way to a note (a stored password is kept, unused).
const props = defineProps<{ errors: Record<string, string> }>();
const emit = defineEmits<{ importUrl: [url: string] }>();

// A connection URL pasted into the host field fills the whole form instead (WP 1.11 scope item 2).
function onPaste(event: ClipboardEvent, field: ConnectionFieldSpec): void {
  if (field.key !== 'host') return;
  const text = event.clipboardData?.getData('text') ?? '';
  if (!looksLikeUrl(text)) return;
  event.preventDefault();
  emit('importUrl', text);
}
const store = useConnectionDraftStore();
const { t } = useI18n();
const advanced = shallowRef(false);
const signIn = computed(() => store.draft?.auth?.kind ?? null);

const fields = computed(() => store.driver?.fields ?? []);
const main = computed(() => fields.value.filter((f) => f.group === 'main'));
const extra = computed(() => fields.value.filter((f) => f.group === 'advanced'));

// A known key is translated while the driver keeps its standard English label; a driver that names the field itself
// (libSQL's "Auth token" on `password`) shows its own label (DriverInfo.fields).
const STANDARD_LABELS: Record<string, string | undefined> = catalog.connections.field;
const label = (field: ConnectionFieldSpec): string =>
  STANDARD_LABELS[field.key] === field.label ? t(`connections.field.${field.key}`) : field.label;
const value = (field: ConnectionFieldSpec): string | number | null =>
  store.draft ? fieldValue(store.draft, field.key) : null;
const set = (field: ConnectionFieldSpec, next: string | number | null): void => {
  if (store.draft) setFieldValue(store.draft, field.key, next);
};
// New… names a file that does not exist yet, so the driver has to create it when it opens (ROB-121).
const createFile = (): void => {
  const create = fields.value.find((f) => f.key === 'options.create');
  if (create) set(create, 'true');
};
const inputId = (field: ConnectionFieldSpec): string => `connections-form-${field.key.replace('.', '-')}`;
</script>

<template>
  <div class="grid gap-3">
    <template
      v-for="group in [main, ...(advanced ? [extra] : [])]"
      :key="group === main ? 'main' : 'advanced'"
    >
      <div v-for="field in group" :key="field.key" class="grid gap-1">
        <template v-if="field.kind === 'password'">
          <p
            v-if="signIn"
            class="text-muted-foreground text-sm"
            data-testid="connections.form.passwordBySignIn"
          >
            {{
              t('connections.cloud.signIn.replacesPassword', {
                method: t(`connections.cloud.signIn.kinds.${signIn}`),
              })
            }}
          </p>
          <SecretField v-else secret-key="dbPassword" :label="label(field)" />
        </template>
        <div v-else-if="field.kind === 'boolean'" class="flex items-center gap-2">
          <CommonCheckbox
            :id="inputId(field)"
            :model-value="value(field) === 'true'"
            :data-testid="`connections.form.field.${field.key}`"
            @update:model-value="(v) => set(field, v === true ? 'true' : 'false')"
          />
          <CommonLabel :for="inputId(field)">{{ label(field) }}</CommonLabel>
        </div>
        <template v-else>
          <CommonLabel :for="inputId(field)"
            >{{ label(field)
            }}<span v-if="field.required" aria-hidden="true">
              {{ t('connections.form.requiredMark') }}</span
            ></CommonLabel
          >
          <FileInput
            v-if="field.kind === 'file'"
            :id="inputId(field)"
            :test-id="`connections.form.field.${field.key}`"
            :model-value="value(field) === null ? null : String(value(field))"
            :placeholder="field.placeholder"
            :invalid="props.errors[field.key] !== undefined"
            :grant="field.key === 'file' ? 'database' : undefined"
            :new-file="field.key === 'file' && field.fileMode === 'openOrCreate'"
            @update:model-value="(v) => set(field, v)"
            @created="createFile"
          />
          <CommonNativeSelect
            v-else-if="field.kind === 'select'"
            :id="inputId(field)"
            :model-value="value(field) ?? ''"
            :data-testid="`connections.form.field.${field.key}`"
            @change="(e: Event) => set(field, (e.target as HTMLSelectElement).value || null)"
          >
            <CommonNativeSelectOption value="">{{ t('connections.form.notSet') }}</CommonNativeSelectOption>
            <CommonNativeSelectOption
              v-for="choice in field.choices ?? []"
              :key="choice.value"
              :value="choice.value"
              >{{ choice.label }}</CommonNativeSelectOption
            >
          </CommonNativeSelect>
          <CommonInput
            v-else
            :id="inputId(field)"
            :type="field.kind === 'number' ? 'number' : 'text'"
            :model-value="value(field) === null || Number.isNaN(value(field)) ? '' : String(value(field))"
            :placeholder="field.placeholder"
            :aria-invalid="props.errors[field.key] !== undefined || undefined"
            :data-testid="`connections.form.field.${field.key}`"
            @update:model-value="(v) => set(field, String(v))"
            @paste="onPaste($event, field)"
          />
        </template>
        <p v-if="field.help" class="text-muted-foreground text-xs">{{ field.help }}</p>
        <p
          v-if="props.errors[field.key]"
          class="text-destructive text-xs"
          :data-testid="`connections.form.error.${field.key}`"
        >
          {{ t(props.errors[field.key] ?? '') }}
        </p>
      </div>
    </template>
    <CommonButton
      v-if="extra.length > 0"
      type="button"
      variant="ghost"
      class="justify-self-start"
      :aria-expanded="advanced"
      data-testid="connections.form.advanced"
      @click="advanced = !advanced"
    >
      <ChevronDown v-if="advanced" class="size-3.5" />
      <ChevronRight v-else class="size-3.5" />
      {{ t('connections.form.advanced') }}
    </CommonButton>
  </div>
</template>
