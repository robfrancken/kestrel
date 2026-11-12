<script setup lang="ts">
import { SMOKE_CHECKS_MAX, SMOKE_SCALAR_OPS } from '@suite/contracts';
import {
  CommonButton,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { computed, nextTick } from 'vue';
import { useI18n } from 'vue-i18n';

import { blankSmokeCheck, type SmokeCheckForm, type SmokeExpectForm } from '../composables/recipe-form';
import RecipeField from './RecipeField.vue';

// The Recipe form's smoke checks (deploy Phase 4 plan §3.1.1, WP 15.22): read-only checks of the live release, each with
// the schema's fields (a name, an id, SQL or code, and what it expects), added, edited and removed here and validated
// by the same schema as the rest of the recipe. They join the recipe's approval, so a changed check is allowed again
// before it runs.
defineProps<{ errorOf: (field: string) => string | undefined }>();
/** The parent's reactive draft of the checks, edited in place. */
const checks = defineModel<SmokeCheckForm[]>('checks', { required: true });
const emit = defineEmits<{ touched: [] }>();
const { t } = useI18n();

const EXPECTS: Readonly<Record<SmokeCheckForm['kind'], readonly SmokeExpectForm[]>> = {
  sql: ['rows', 'noRows', 'compare'],
  code: ['noException', 'truthy'],
};

const addOff = computed(() =>
  checks.value.length >= SMOKE_CHECKS_MAX ? t('deploy.recipe.smokeMax', { max: SMOKE_CHECKS_MAX }) : null,
);

async function add(): Promise<void> {
  if (addOff.value !== null) return;
  checks.value.push(blankSmokeCheck());
  emit('touched');
  // The new check's first field takes focus, so the user types into it.
  await nextTick();
  document.getElementById(`deploy-recipe-smoke-${checks.value.length - 1}-name`)?.focus();
}

function remove(index: number): void {
  checks.value.splice(index, 1);
  emit('touched');
}

/** A changed kind keeps the expectation when it fits, else takes the kind's first. */
function onKind(check: SmokeCheckForm, value: unknown): void {
  if (value !== 'sql' && value !== 'code') return;
  check.kind = value;
  if (!EXPECTS[value].includes(check.expect)) check.expect = EXPECTS[value][0] ?? 'rows';
  emit('touched');
}

const expectLabel = (expect: SmokeExpectForm): string =>
  t(expect === 'compare' ? 'deploy.recipe.smokeCompare' : `deploy.smoke.expect.${expect}`);
</script>

<template>
  <fieldset
    class="border-line grid gap-3 rounded-[var(--suite-radius-card)] border px-3 py-2.5"
    data-testid="deploy.recipe.smoke"
  >
    <legend class="text-text-2 px-1 text-xs font-medium">{{ t('deploy.recipe.smoke') }}</legend>
    <p class="text-text-3 text-xs">{{ t('deploy.recipe.smokeHint') }}</p>
    <p v-if="errorOf('smoke')" class="text-danger text-xs" data-testid="deploy.recipe.smoke.error">
      {{ t(errorOf('smoke') ?? '') }}
    </p>
    <article
      v-for="(check, index) in checks"
      :key="index"
      class="border-line grid gap-3 rounded-[var(--suite-radius-card)] border p-3"
      :data-testid="`deploy.recipe.smoke.${index}`"
    >
      <div class="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto]">
        <RecipeField
          v-model="check.name"
          :field="`smoke.${index}.name`"
          :label="t('deploy.recipe.smokeName')"
          :error="errorOf(`smoke.${index}.name`)"
        />
        <RecipeField
          v-model="check.id"
          :field="`smoke.${index}.id`"
          :label="t('deploy.recipe.smokeId')"
          :hint="t('deploy.recipe.smokeIdHint')"
          :error="errorOf(`smoke.${index}.id`)"
        />
        <CommonButton
          type="button"
          size="sm"
          variant="ghost"
          class="self-start sm:mt-5"
          :aria-label="t('deploy.recipe.smokeRemoveLabel', { name: check.name || check.id || index + 1 })"
          :data-testid="`deploy.recipe.smoke.${index}.remove`"
          @click="remove(index)"
          >{{ t('deploy.recipe.smokeRemove') }}</CommonButton
        >
      </div>
      <div class="grid gap-1">
        <CommonLabel :id="`deploy-recipe-smoke-${index}-kind`" class="text-text-2 text-xs font-medium">{{
          t('deploy.recipe.smokeKind')
        }}</CommonLabel>
        <CommonToggleGroup
          type="single"
          variant="outline"
          size="sm"
          :spacing="0"
          :model-value="check.kind"
          :aria-labelledby="`deploy-recipe-smoke-${index}-kind`"
          class="justify-self-start"
          :data-testid="`deploy.recipe.smoke.${index}.kind`"
          @update:model-value="onKind(check, $event)"
        >
          <CommonToggleGroupItem
            v-for="kind in ['sql', 'code'] as const"
            :key="kind"
            :value="kind"
            class="px-3 text-xs"
            :data-testid="`deploy.recipe.smoke.${index}.kind.${kind}`"
            >{{ t(`deploy.smoke.kind.${kind}`) }}</CommonToggleGroupItem
          >
        </CommonToggleGroup>
      </div>
      <RecipeField
        v-model="check.text"
        :field="`smoke.${index}.text`"
        kind="lines"
        :label="t(check.kind === 'sql' ? 'deploy.recipe.smokeSql' : 'deploy.recipe.smokeCode')"
        :error="errorOf(`smoke.${index}.text`)"
      />
      <div class="grid gap-3 sm:grid-cols-[minmax(0,2fr)_6rem_minmax(0,1fr)]">
        <div class="grid content-start gap-1">
          <CommonLabel :for="`deploy-recipe-smoke-${index}-expect`" class="text-text-2 text-xs font-medium">{{
            t('deploy.recipe.smokeExpect')
          }}</CommonLabel>
          <!-- Keyed by kind: a select whose options are all swapped can keep showing a stale choice. -->
          <CommonNativeSelect
            :id="`deploy-recipe-smoke-${index}-expect`"
            :key="check.kind"
            v-model="check.expect"
            class="h-8 text-xs"
            :data-testid="`deploy.recipe.smoke.${index}.expect`"
          >
            <CommonNativeSelectOption v-for="expect in EXPECTS[check.kind]" :key="expect" :value="expect">{{
              expectLabel(expect)
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
        <template v-if="check.kind === 'sql' && check.expect === 'compare'">
          <div class="grid content-start gap-1">
            <CommonLabel :for="`deploy-recipe-smoke-${index}-op`" class="text-text-2 text-xs font-medium">{{
              t('deploy.recipe.smokeOp')
            }}</CommonLabel>
            <CommonNativeSelect
              :id="`deploy-recipe-smoke-${index}-op`"
              v-model="check.op"
              class="h-8 text-xs"
              :data-testid="`deploy.recipe.smoke.${index}.op`"
            >
              <CommonNativeSelectOption v-for="op in SMOKE_SCALAR_OPS" :key="op" :value="op">{{
                t(`deploy.smoke.op.${op}`)
              }}</CommonNativeSelectOption>
            </CommonNativeSelect>
          </div>
          <RecipeField
            v-model="check.value"
            :field="`smoke.${index}.value`"
            :label="t('deploy.recipe.smokeValue')"
            :hint="t('deploy.recipe.smokeValueHint')"
            :error="errorOf(`smoke.${index}.value`)"
          />
        </template>
      </div>
    </article>
    <CommonButton
      type="button"
      size="sm"
      variant="outline"
      class="justify-self-start"
      :disabled-reason="addOff"
      data-testid="deploy.recipe.smoke.add"
      @click="add"
      >{{ t('deploy.recipe.smokeAdd') }}</CommonButton
    >
  </fieldset>
</template>
