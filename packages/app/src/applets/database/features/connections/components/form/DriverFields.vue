<script setup lang="ts">
import type { ConnectionFieldSpec } from '@suite/contracts';
import {
  CommonCheckbox,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  fieldValue,
  setFieldValue,
  useConnectionDraftStore,
} from '#app/applets/database/features/connections/stores/draft';
import { fieldsBySignIn } from '#app/applets/database/features/connections/cloud/rules';
import { looksLikeUrl } from '#app/applets/database/features/connections/composables/url-paste';
import catalog from '#app/applets/database/features/connections/locales/en.json';
import FileInput from '#app/shared/components/FileInput.vue';
import SecretField from './SecretField.vue';

// The engine's own fields, rendered from DriverInfo.fields (WP 1.11 scope item 2), in the parent's grid (UI-4a, board
// NebAdd): `main` is what the board shows (host, database, user, password, a file), `more` what folds under the form's
// "More" (the port and the driver's advanced fields). The password field is a secret (SecretField). WP 5.19: cloud
// sign-in replaces the password with a token, so while one is chosen the field gives way to a note (a stored password
// is kept, unused). B10: the fields a sign-in fills itself (Cloud SQL's host and port, Redshift's user) are hidden.
const props = defineProps<{ errors: Record<string, string>; part: 'main' | 'more' }>();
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
const signIn = computed(() => store.draft?.auth?.kind ?? null);

/** Main fields that fold under "More" all the same: the port is rarely changed from the engine's default. */
const FOLDED = new Set(['port']);
const bySignIn = computed(() => fieldsBySignIn(store.draft?.auth));
const fields = computed(() => (store.driver?.fields ?? []).filter((f) => !bySignIn.value.has(f.key)));
const shown = computed(() =>
  fields.value.filter((f) =>
    props.part === 'main'
      ? f.group === 'main' && !FOLDED.has(f.key)
      : f.group !== 'main' || FOLDED.has(f.key),
  ),
);
/** Fields that take the grid's full width: a file path, a checkbox, a note. */
const wide = (field: ConnectionFieldSpec): boolean =>
  field.kind === 'file' || field.kind === 'boolean' || (field.kind === 'password' && signIn.value !== null);

// A known key is translated while the driver keeps its standard English label; a driver that names the field itself
// (libSQL's "Auth token" on `password`) shows its own label (DriverInfo.fields).
const STANDARD_LABELS: Record<string, string | undefined> = catalog.connections.field;
const label = (field: ConnectionFieldSpec): string =>
  STANDARD_LABELS[field.key] === field.label ? t(`connections.field.${field.key}`) : field.label;
// A driver's placeholder is a sample value: "e.g." keeps an empty field from reading as filled in.
const example = (field: ConnectionFieldSpec): string | undefined =>
  field.placeholder ? t('connections.form.example', { value: field.placeholder }) : undefined;
const value = (field: ConnectionFieldSpec): string | number | null =>
  store.draft ? fieldValue(store.draft, field.key) : null;
const set = (field: ConnectionFieldSpec, next: string | number | null): void => {
  if (!store.draft) return;
  setFieldValue(store.draft, field.key, next);
  if (field.key === 'file') store.nameAfterFile();
};
// New… names a file that does not exist yet, so the driver has to create it when it opens (ROB-121).
const createFile = (): void => {
  const create = fields.value.find((f) => f.key === 'options.create');
  if (create) set(create, 'true');
};
const inputId = (field: ConnectionFieldSpec): string => `connections-form-${field.key.replace('.', '-')}`;
</script>

<template>
  <div class="contents">
    <div
      v-for="field in shown"
      :key="field.key"
      class="grid content-start gap-1.5"
      :class="wide(field) ? 'sm:col-span-2' : ''"
    >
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
          :placeholder="example(field)"
          :invalid="props.errors[field.key] !== undefined"
          :grant="field.key === 'file' ? 'database' : undefined"
          :new-file="field.key === 'file' && field.fileMode === 'openOrCreate'"
          :end-in-view="field.key === 'file'"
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
          :placeholder="example(field)"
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
  </div>
</template>
