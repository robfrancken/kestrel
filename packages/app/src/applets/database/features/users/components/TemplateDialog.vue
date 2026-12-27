<script setup lang="ts">
import { PRINCIPAL_NAME_MAX, type SecurityTemplateSpec } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { missingScope, templateWarning } from '../composables/templates';
import AccountFields from './AccountFields.vue';

// From template… (WP 5.11 plan §2.9, Task 7.1): the driver's presets, which create a login account, and its
// administrative bundles, which grant to the selected account. The user picks the template, its scope (the database,
// and on Postgres the schema, the same scope the privileges view shows), and for a preset the new account's name, host
// and password. Add to changes stages it all for the same review as any other change; the password goes to the secret
// box.

const props = defineProps<{
  open: boolean;
  templates: SecurityTemplateSpec[];
  hosts: boolean;
  databases: string[];
  schemas: string[];
  database: string | null;
  schema: string | null;
  /** The selected account as the list shows it (accountLabel), for a bundle; null when none is selected. */
  account: string | null;
  /** The connection's engine and server version, for caveats a template's preview can't show. */
  server: { engine: string; serverVersionNumber: number | null } | null;
}>();
const emit = defineEmits<{
  /** A preset's new account, or null for a bundle (it grants to the selected account). */
  stage: [template: SecurityTemplateSpec, account: { name: string; host?: string; password?: string } | null];
  database: [name: string];
  schema: [name: string];
  close: [];
}>();
const i18n = useI18n();
const { t } = i18n;
const prefix = useId();

const chosen = shallowRef('');
const name = shallowRef('');
const host = shallowRef('%');
const password = shallowRef('');
const confirm = shallowRef('');
watch(
  () => props.open,
  () => {
    chosen.value = props.templates[0]?.id ?? '';
    name.value = '';
    host.value = '%';
    password.value = '';
    confirm.value = '';
  },
);

const template = computed(() => props.templates.find((found) => found.id === chosen.value) ?? null);
const levels = computed(() => new Set(template.value?.grants.map((grant) => grant.on) ?? []));
const needsDatabase = computed(
  () => levels.value.has('database') || levels.value.has('schema') || levels.value.has('schemaObjects'),
);
const needsSchema = computed(() => levels.value.has('schema') || levels.value.has('schemaObjects'));
const mismatch = computed(() => confirm.value !== password.value);
const warning = computed(() => (template.value ? templateWarning(template.value, props.server) : null));
const nameOf = (spec: SecurityTemplateSpec): string =>
  i18n.te(`users.template.names.${spec.id}`) ? t(`users.template.names.${spec.id}`) : spec.label;

// UI clarity: why Add to changes is disabled, or null when it isn't (a mismatch already says so above).
const stageBlocked = computed(() => {
  const spec = template.value;
  if (!spec) return t('users.blocked.chooseTemplate');
  const missing = missingScope(spec, { database: props.database, schema: props.schema });
  if (missing === 'database') return t('users.blocked.chooseDatabase');
  if (missing === 'schema') return t('users.blocked.chooseSchema');
  if (!spec.createsUser) return props.account === null ? t('users.blocked.chooseAccount') : null;
  if (name.value.trim() === '') return t('users.blocked.name');
  if (name.value.length > PRINCIPAL_NAME_MAX)
    return t('users.blocked.nameTooLong', { max: PRINCIPAL_NAME_MAX });
  // A preset creates a login account, which must never sign in without a password.
  if (password.value === '') return t('users.blocked.noPassword');
  return null;
});
const ready = computed(() => stageBlocked.value === null && !mismatch.value);

function stage(): void {
  const spec = template.value;
  if (!spec || !ready.value) return;
  emit(
    'stage',
    spec,
    spec.createsUser
      ? {
          name: name.value.trim(),
          ...(props.hosts ? { host: host.value.trim() || '%' } : {}),
          password: password.value,
        }
      : null,
  );
  password.value = '';
  confirm.value = '';
}
</script>

<template>
  <CommonDialog :open="open" @update:open="(open: boolean) => !open && emit('close')">
    <CommonDialogContent class="sm:max-w-lg" data-testid="users.template.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('users.template.title') }}</CommonDialogTitle>
      </CommonDialogHeader>
      <form class="grid gap-3" @submit.prevent="stage">
        <div class="grid gap-1">
          <CommonLabel :for="`${prefix}-template`">{{ t('users.template.template') }}</CommonLabel>
          <CommonNativeSelect
            :id="`${prefix}-template`"
            v-model="chosen"
            size="form"
            class="w-full"
            data-testid="users.template.list"
          >
            <CommonNativeSelectOption v-for="spec in templates" :key="spec.id" :value="spec.id">{{
              nameOf(spec)
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
          <p v-if="template" class="text-text-2 text-xs" data-testid="users.template.grants">
            {{
              template.createsUser
                ? t('users.template.createsUser')
                : account === null
                  ? t('users.template.grantsToSelected')
                  : t('users.template.grantsTo', { account })
            }}
            <span v-for="grant in template.grants" :key="grant.on" class="block font-mono">
              {{
                t('users.template.grantLine', {
                  level: t(`users.template.level.${grant.on}`),
                  privileges: grant.privileges.join(', '),
                })
              }}
            </span>
          </p>
        </div>
        <div v-if="needsDatabase" class="grid gap-1">
          <CommonLabel :for="`${prefix}-database`">{{ t('users.matrix.database') }}</CommonLabel>
          <CommonNativeSelect
            :id="`${prefix}-database`"
            size="form"
            class="w-full"
            :model-value="database ?? ''"
            data-testid="users.template.scope"
            @change="(event: Event) => emit('database', (event.target as HTMLSelectElement).value)"
          >
            <CommonNativeSelectOption v-for="db in databases" :key="db" :value="db">{{
              visibleControls(db)
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
        <div v-if="needsSchema" class="grid gap-1">
          <CommonLabel :for="`${prefix}-schema`">{{ t('users.matrix.schema') }}</CommonLabel>
          <CommonNativeSelect
            :id="`${prefix}-schema`"
            size="form"
            class="w-full"
            :model-value="schema ?? ''"
            data-testid="users.template.schema"
            @change="(event: Event) => emit('schema', (event.target as HTMLSelectElement).value)"
          >
            <CommonNativeSelectOption v-for="option in schemas" :key="option" :value="option">{{
              visibleControls(option)
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
        <p v-if="warning" class="text-warning text-xs" role="note" data-testid="users.template.warning">
          {{ t(`users.template.warning.${warning}`) }}
        </p>
        <p
          v-if="levels.has('schemaObjects')"
          class="text-text-2 text-xs"
          role="note"
          data-testid="users.template.later"
        >
          {{ t('users.template.later') }}
        </p>
        <AccountFields
          v-if="template?.createsUser"
          v-model:name="name"
          v-model:host="host"
          v-model:password="password"
          v-model:confirm="confirm"
          :hosts="hosts"
          :with-password="true"
          test-id-prefix="users.template"
        />
        <p class="text-text-2 text-xs">{{ t('users.staged') }}</p>
        <CommonDialogFooter>
          <p
            v-if="stageBlocked"
            class="text-muted-foreground self-center text-xs sm:mr-auto"
            data-testid="users.template.disabledReason"
          >
            {{ stageBlocked }}
          </p>
          <CommonButton
            type="button"
            variant="secondary"
            data-testid="users.template.cancel"
            @click="emit('close')"
            >{{ t('users.cancel') }}</CommonButton
          >
          <CommonButton
            type="submit"
            :disabled="!ready"
            :disabled-reason="stageBlocked"
            data-testid="users.template.stage"
            >{{ t('users.new.create') }}</CommonButton
          >
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>
