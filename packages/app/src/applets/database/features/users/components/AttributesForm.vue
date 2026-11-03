<script setup lang="ts">
import type { DbPrincipal, PrincipalAttributeSpec, PrincipalDraft } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, reactive, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { attributePatch, type AttributeValues } from '../composables/attributes';

// An account's attributes (WP 5.11 plan §2.9): a form built from the driver's descriptor (a checkbox per boolean, a
// number per limit, text per timestamp, a choice per select), labelled from the locale where the key is known and from
// the driver's English label otherwise. Every edit emits the patch of what now differs from the account as listed, or
// null; the tab stages or unstages it. Rename, a new password and Drop are actions; the connection's own account can't
// be renamed or dropped (the core refuses any other lock-out at review).

type Patch = Partial<Omit<PrincipalDraft, 'password'>>;

const props = defineProps<{
  principal: DbPrincipal;
  specs: PrincipalAttributeSpec[];
  /** The account's staged patch, if any: the form starts from it. */
  staged: Patch | null;
  canChange: boolean;
}>();
const emit = defineEmits<{ patch: [patch: Patch | null]; password: []; rename: []; drop: [] }>();
const i18n = useI18n();
const { t } = i18n;
const prefix = useId();
// UI clarity: why Rename and Drop are disabled, or null when they aren't.
const ownBlocked = computed(() => (props.principal.current === true ? t('users.blocked.own') : null));

const values = reactive<{ canLogin: boolean; attributes: AttributeValues }>({
  canLogin: true,
  attributes: {},
});

function reset(): void {
  const staged = props.staged ?? {};
  values.canLogin = staged.canLogin ?? props.principal.canLogin;
  values.attributes = Object.fromEntries(
    props.specs.map((spec) => [
      spec.key,
      staged.attributes?.[spec.key] ?? props.principal.attributes[spec.key] ?? null,
    ]),
  );
}
watch(() => [props.principal, props.specs, props.staged] as const, reset, { immediate: true });

function changed(): void {
  emit(
    'patch',
    attributePatch(props.principal, { canLogin: values.canLogin, attributes: { ...values.attributes } }),
  );
}

function setLogin(value: boolean): void {
  values.canLogin = value;
  changed();
}

function setValue(key: string, value: string | number | boolean | null): void {
  values.attributes = { ...values.attributes, [key]: value };
  changed();
}

const label = (spec: PrincipalAttributeSpec): string =>
  i18n.te(`users.attribute.${spec.key}`) ? t(`users.attribute.${spec.key}`) : spec.label;
// What a powerful grant lets the account do, for the attributes that need saying (UI clarity audit item 18).
const help = (spec: PrincipalAttributeSpec): string | null =>
  i18n.te(`users.attributeHelp.${spec.key}`) ? t(`users.attributeHelp.${spec.key}`) : null;

const text = (value: string | number | boolean | null | undefined): string =>
  value === null || value === undefined ? '' : String(value);

function onInteger(spec: PrincipalAttributeSpec, raw: string): void {
  const value = raw.trim() === '' ? null : Number(raw);
  setValue(spec.key, value === null || Number.isNaN(value) ? null : value);
}
</script>

<template>
  <form class="grid gap-3" data-testid="users.attributes" @submit.prevent>
    <div class="flex items-center gap-2">
      <CommonCheckbox
        :id="`${prefix}-login`"
        :model-value="values.canLogin"
        :disabled="!canChange"
        data-testid="users.attributes.canLogin"
        @update:model-value="(value) => setLogin(value === true)"
      />
      <CommonLabel :for="`${prefix}-login`">{{ t('users.attributes.canLogin') }}</CommonLabel>
    </div>
    <template v-for="spec in specs" :key="spec.key">
      <div v-if="spec.kind === 'boolean'" class="grid gap-0.5">
        <div class="flex items-center gap-2">
          <CommonCheckbox
            :id="`${prefix}-${spec.key}`"
            :model-value="values.attributes[spec.key] === true"
            :disabled="!canChange"
            :aria-describedby="help(spec) ? `${prefix}-${spec.key}-help` : undefined"
            :data-key="spec.key"
            data-testid="users.attributes.field"
            @update:model-value="(value) => setValue(spec.key, value === true)"
          />
          <CommonLabel :for="`${prefix}-${spec.key}`">{{ label(spec) }}</CommonLabel>
        </div>
        <p
          v-if="help(spec)"
          :id="`${prefix}-${spec.key}-help`"
          class="text-text-2 pl-6 text-xs"
          :data-key="spec.key"
          data-testid="users.attributes.help"
        >
          {{ help(spec) }}
        </p>
      </div>
      <div v-else class="grid max-w-sm gap-1">
        <CommonLabel :for="`${prefix}-${spec.key}`">{{ label(spec) }}</CommonLabel>
        <CommonNativeSelect
          v-if="spec.kind === 'select'"
          :id="`${prefix}-${spec.key}`"
          :model-value="text(values.attributes[spec.key])"
          :disabled="!canChange"
          :data-key="spec.key"
          data-testid="users.attributes.field"
          @change="(event: Event) => setValue(spec.key, (event.target as HTMLSelectElement).value || null)"
        >
          <CommonNativeSelectOption value="">{{ t('users.attributes.default') }}</CommonNativeSelectOption>
          <CommonNativeSelectOption v-for="choice in spec.choices ?? []" :key="choice" :value="choice">{{
            choice
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <CommonInput
          v-else
          :id="`${prefix}-${spec.key}`"
          :type="spec.kind === 'integer' ? 'number' : 'text'"
          :min="spec.min"
          :max="spec.max"
          :model-value="text(values.attributes[spec.key])"
          :placeholder="spec.kind === 'timestamp' ? t('users.attributes.timestampHint') : undefined"
          :disabled="!canChange"
          :data-key="spec.key"
          data-testid="users.attributes.field"
          @change="
            (event: Event) =>
              spec.kind === 'integer'
                ? onInteger(spec, (event.target as HTMLInputElement).value)
                : setValue(spec.key, (event.target as HTMLInputElement).value.trim() || null)
          "
        />
        <p v-if="spec.kind === 'integer' && spec.unlimited !== undefined" class="text-text-3 text-xs">
          {{ t('users.attributes.unlimited', { value: spec.unlimited }) }}
        </p>
      </div>
    </template>
    <div v-if="canChange" class="flex flex-wrap gap-2 pt-1">
      <CommonButton
        size="sm"
        variant="outline"
        data-testid="users.attributes.setPassword"
        @click="emit('password')"
        >{{ t('users.attributes.setPassword') }}</CommonButton
      >
      <CommonButton
        size="sm"
        variant="outline"
        :disabled="ownBlocked !== null"
        data-testid="users.attributes.rename"
        @click="emit('rename')"
        >{{ t('users.attributes.rename') }}</CommonButton
      >
      <CommonButton
        size="sm"
        variant="outline"
        :disabled="ownBlocked !== null"
        data-testid="users.attributes.drop"
        @click="emit('drop')"
        >{{ t('users.attributes.drop') }}</CommonButton
      >
      <p
        v-if="ownBlocked"
        class="text-text-2 basis-full text-xs"
        data-testid="users.attributes.disabledReason"
      >
        {{ ownBlocked }}
      </p>
    </div>
  </form>
</template>
