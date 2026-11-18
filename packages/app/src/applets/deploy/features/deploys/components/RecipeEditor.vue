<script setup lang="ts">
import { DeployMigratePreviewSchema, type DeployProjectSection } from '@suite/contracts';
import { CircleMinus, GitBranch, Layers, Zap } from '@lucide/vue';
import {
  CommonButton,
  CommonCard,
  CommonLabel,
  CommonMoreFold,
  CommonSwitch,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { computed, onMounted, reactive, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { blankEnvironment, formErrors, fromForm, toForm, type RecipeForm } from '../composables/recipe-form';
import { PROJECT_FILE } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import RecipeEnvironment from './RecipeEnvironment.vue';
import RecipeField from './RecipeField.vue';
import RecipeSmokeChecks from './RecipeSmokeChecks.vue';

// The Recipe tab's form (deploy applet design §3.2, §4.1 "Recipe"; UI design pass v2, board OrbRecipe), behind Edit
// recipe once a recipe is saved: the project file's `deploy` key grouped as cards (Getting the code, Building, Going
// live and each environment), with the shared paths and the commands before and after the switch folded under "More"
// (which opens while one of them is wrong), validated inline by the contract's schema, and Save to project file, which
// names the file it writes and goes back to the summary. Create recipe starts from the core's suggestion (detected
// facts only). The recipe is the team's: a saved change needs this machine's approval again before it runs (review of
// #147); so do its smoke checks and each environment's overrides.
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();
const ui = useDeployUiStore();

const base = computed((): DeployProjectSection | null => ui.draft ?? store.recipe?.section ?? null);
/** The section the form edits: without one, an empty recipe until the suggestion arrives. */
const form = reactive<RecipeForm>(toForm(base.value ?? { recipe: emptyRecipe(), environments: {} }));
const saving = shallowRef(false);
const touched = shallowRef(false);

function emptyRecipe(): DeployProjectSection['recipe'] {
  return {
    strategy: 'releases',
    keepReleases: 5,
    shared: ['.env', 'storage'],
    build: [],
    beforeSwitch: [],
    afterSwitch: [],
    healthCheck: null,
    timeoutMinutes: 30,
    steps: [],
  };
}

/** Every environment of the Project gets a row, the ones the recipe doesn't name yet blank. */
function addEnvironments(): void {
  for (const env of store.project?.environments ?? []) form.environments[env.key] ??= blankEnvironment();
}

function reset(section: DeployProjectSection | null): void {
  Object.assign(form, toForm(section ?? { recipe: emptyRecipe(), environments: {} }));
  addEnvironments();
  touched.value = false;
}
watch(base, reset, { immediate: true });
watch(() => store.project, addEnvironments);

onMounted(async () => {
  if (base.value !== null) return;
  const suggested = await store.suggest();
  if (suggested && ui.draft === null && store.recipe?.section == null) ui.draft = suggested;
});

const section = (): DeployProjectSection => base.value ?? { recipe: emptyRecipe(), environments: {} };
const errors = computed(() => formErrors(form, section()));
const valid = computed(() => Object.keys(errors.value).length === 0);
const shownError = (field: string): string | undefined => (touched.value ? errors.value[field] : undefined);
/** Why Save is off: a save on its way, or fields to fix. */
const saveOff = computed(() => {
  if (saving.value) return t('deploy.off.recipe.saving', { file: PROJECT_FILE });
  const n = Object.keys(errors.value).length;
  return touched.value && n > 0 ? t('deploy.off.recipe.invalid', { n }, n) : null;
});
/** Cancel goes back to the saved recipe's summary, dropping what was typed; a recipe not saved yet has none. */
const saved = computed(() => store.recipe?.section != null);
function cancel(): void {
  ui.draft = null;
  ui.editingRecipe = false;
}
const releases = computed(() => form.strategy === 'releases');
/** The fields under "More": it opens when one of them shows an error, so the error is never hidden. */
const FOLDED = ['shared', 'beforeSwitch', 'afterSwitch'] as const;
const moreOpen = shallowRef(false);
watch(
  () => FOLDED.some((field) => shownError(field) !== undefined),
  (wrong) => {
    if (wrong) moreOpen.value = true;
  },
);
const detectedRemote = computed(() => store.project?.detected.gitRemote ?? '');

function onStrategy(value: unknown): void {
  if (value !== 'releases' && value !== 'script') return;
  form.strategy = value;
  // Only the releases strategy uploads (deploy Phase 2 plan PR 18): the script strategy's code is the checkout's own.
  if (value === 'script') form.source = 'fetch';
  touched.value = true;
}

const uploading = computed(() => form.source === 'upload');

function onSource(value: unknown): void {
  if (value !== 'fetch' && value !== 'upload') return;
  form.source = value;
  touched.value = true;
}

/** The migration previews (2.66.0): Laravel's pretend mode, Doctrine's dry run, Prisma's own files, Rails' recorded SQL (2.81.0), or none. */
const PREVIEWS = DeployMigratePreviewSchema.options;

function onPreview(value: unknown): void {
  const parsed = DeployMigratePreviewSchema.safeParse(value);
  if (!parsed.success) return;
  form.migratePreview = parsed.data;
  touched.value = true;
}

async function save(): Promise<void> {
  touched.value = true;
  if (!valid.value || saving.value) return;
  saving.value = true;
  const saved = await store.saveRecipe(fromForm(form, section()));
  saving.value = false;
  if (!saved) return;
  ui.draft = null;
  ui.editingRecipe = false;
  ctx.toasts.show({ kind: 'success', title: t('deploy.recipe.saved', { file: PROJECT_FILE }) });
}
</script>

<template>
  <form
    class="grid gap-8"
    data-testid="deploy.recipe.form"
    novalidate
    @submit.prevent="save"
    @input="touched = true"
  >
    <CommonCard class="gap-4 px-5 py-4" role="group" aria-labelledby="deploy-recipe-code">
      <h3 id="deploy-recipe-code" class="text-text flex items-center gap-2 text-sm font-semibold">
        <GitBranch class="text-text-3 size-4" aria-hidden="true" />
        {{ t('deploy.recipe.group.code') }}
      </h3>
      <div class="grid gap-1">
        <CommonLabel id="deploy-recipe-strategy" class="text-text text-sm font-medium">{{
          t('deploy.recipe.strategy')
        }}</CommonLabel>
        <CommonToggleGroup
          type="single"
          variant="outline"
          size="sm"
          :spacing="0"
          :model-value="form.strategy"
          aria-labelledby="deploy-recipe-strategy"
          class="justify-self-start"
          data-testid="deploy.recipe.strategy"
          @update:model-value="onStrategy"
        >
          <CommonToggleGroupItem
            v-for="strategy in ['releases', 'script']"
            :key="strategy"
            :value="strategy"
            class="px-3 text-xs"
            :data-testid="`deploy.recipe.strategy.${strategy}`"
            >{{ t(`deploy.recipe.strategyName.${strategy}`) }}</CommonToggleGroupItem
          >
        </CommonToggleGroup>
        <p class="text-text-3 text-xs">{{ t(`deploy.recipe.strategyHint.${form.strategy}`) }}</p>
      </div>
      <template v-if="releases">
        <div class="grid gap-1">
          <CommonLabel id="deploy-recipe-source" class="text-text text-sm font-medium">{{
            t('deploy.recipe.source')
          }}</CommonLabel>
          <CommonToggleGroup
            type="single"
            variant="outline"
            size="sm"
            :spacing="0"
            :model-value="form.source"
            aria-labelledby="deploy-recipe-source"
            class="justify-self-start"
            data-testid="deploy.recipe.source"
            @update:model-value="onSource"
          >
            <CommonToggleGroupItem
              v-for="source in ['fetch', 'upload']"
              :key="source"
              :value="source"
              class="px-3 text-xs"
              :data-testid="`deploy.recipe.source.${source}`"
              >{{ t(`deploy.recipe.sourceName.${source}`) }}</CommonToggleGroupItem
            >
          </CommonToggleGroup>
          <p class="text-text-3 text-xs">{{ t(`deploy.recipe.sourceHint.${form.source}`) }}</p>
          <p v-if="shownError('source')" class="text-danger text-xs" data-testid="deploy.recipe.source.error">
            {{ t(shownError('source') ?? '') }}
          </p>
        </div>
        <div class="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <RecipeField
            v-if="!uploading"
            v-model="form.repository"
            field="repository"
            :label="t('deploy.recipe.repository')"
            :hint="t('deploy.recipe.repositoryHint')"
            :placeholder="detectedRemote"
            :error="shownError('repository')"
          />
          <RecipeField
            v-model="form.php"
            field="php"
            :label="t('deploy.recipe.php')"
            :placeholder="t('deploy.recipe.phpPlaceholder')"
            :error="shownError('php')"
          />
        </div>
      </template>
    </CommonCard>

    <CommonCard class="gap-4 px-5 py-4" role="group" aria-labelledby="deploy-recipe-build">
      <h3 id="deploy-recipe-build" class="text-text flex items-center gap-2 text-sm font-semibold">
        <Layers class="text-text-3 size-4" aria-hidden="true" />
        {{ t('deploy.recipe.group.build') }}
      </h3>
      <RecipeField
        v-if="releases"
        v-model="form.build"
        field="build"
        kind="lines"
        :label="t('deploy.recipe.build')"
        :hint="t('deploy.recipe.linesHint')"
        :error="shownError('build')"
      />
      <RecipeField
        v-else
        v-model="form.steps"
        field="steps"
        kind="lines"
        :label="t('deploy.recipe.steps')"
        :hint="t('deploy.recipe.stepsHint')"
        :error="shownError('steps')"
      />
      <RecipeField
        v-model="form.timeoutMinutes"
        field="timeoutMinutes"
        kind="number"
        class="sm:max-w-[50%]"
        :label="t('deploy.recipe.timeoutMinutes')"
        :error="shownError('timeoutMinutes')"
      />
    </CommonCard>

    <CommonCard class="gap-4 px-5 py-4" role="group" aria-labelledby="deploy-recipe-live">
      <h3 id="deploy-recipe-live" class="text-text flex items-center gap-2 text-sm font-semibold">
        <Zap class="text-text-3 size-4" aria-hidden="true" />
        {{ t('deploy.recipe.group.live') }}
      </h3>
      <template v-if="releases">
        <div class="grid gap-2">
          <label class="flex items-center gap-2 text-sm font-medium">
            <CommonSwitch
              v-model="form.migrateOn"
              data-testid="deploy.recipe.migrate"
              @update:model-value="touched = true"
            />
            {{ t('deploy.recipe.migrateOn') }}
          </label>
          <template v-if="form.migrateOn">
            <RecipeField
              v-model="form.migrateRun"
              field="migrateRun"
              :label="t('deploy.recipe.migrateRun')"
              :hint="t('deploy.recipe.migrateRunHint')"
              :placeholder="t('deploy.recipe.migratePlaceholder')"
              :error="shownError('migrateRun')"
            />
            <div class="grid gap-1">
              <CommonLabel id="deploy-recipe-migrate-preview" class="text-text text-xs font-medium">{{
                t('deploy.recipe.migratePreview')
              }}</CommonLabel>
              <CommonToggleGroup
                type="single"
                variant="outline"
                size="sm"
                :spacing="0"
                :model-value="form.migratePreview"
                aria-labelledby="deploy-recipe-migrate-preview"
                class="justify-self-start"
                data-testid="deploy.recipe.migratePreview"
                @update:model-value="onPreview"
              >
                <CommonToggleGroupItem
                  v-for="preview in PREVIEWS"
                  :key="preview"
                  :value="preview"
                  class="px-3 text-xs"
                  :data-testid="`deploy.recipe.migratePreview.${preview}`"
                  >{{ t(`deploy.recipe.previewName.${preview}`) }}</CommonToggleGroupItem
                >
              </CommonToggleGroup>
              <p class="text-text-3 text-xs" data-testid="deploy.recipe.migratePreview.hint">
                {{ t(`deploy.recipe.previewHint.${form.migratePreview}`) }}
              </p>
            </div>
          </template>
        </div>
        <RecipeField
          v-model="form.keepReleases"
          field="keepReleases"
          kind="number"
          class="sm:max-w-[50%]"
          :label="t('deploy.recipe.keepReleases')"
          :hint="t('deploy.recipe.keepReleasesHint')"
          :error="shownError('keepReleases')"
        />
        <div class="grid gap-2">
          <label class="flex items-center gap-2 text-sm font-medium">
            <CommonSwitch
              v-model="form.healthOn"
              data-testid="deploy.recipe.health"
              @update:model-value="touched = true"
            />
            {{ t('deploy.recipe.healthOn') }}
          </label>
          <div v-if="form.healthOn" class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_9rem]">
            <RecipeField
              v-model="form.healthUrl"
              field="healthUrl"
              :label="t('deploy.recipe.healthUrl')"
              :hint="t('deploy.recipe.healthUrlHint')"
              :error="shownError('healthUrl')"
            />
            <RecipeField
              v-model="form.healthStatus"
              field="healthStatus"
              kind="number"
              :label="t('deploy.recipe.healthStatus')"
              :error="shownError('healthStatus')"
            />
            <RecipeField
              v-model="form.healthTimeout"
              field="healthTimeout"
              kind="number"
              :label="t('deploy.recipe.healthTimeout')"
              :error="shownError('healthTimeout')"
            />
          </div>
        </div>
      </template>
      <RecipeSmokeChecks v-model:checks="form.smoke" :error-of="shownError" @touched="touched = true" />
    </CommonCard>

    <CommonCard class="gap-4 px-5 py-4" role="group" aria-labelledby="deploy-recipe-environments">
      <h3 id="deploy-recipe-environments" class="text-text flex items-center gap-2 text-sm font-semibold">
        <CircleMinus class="text-text-3 size-4" aria-hidden="true" />
        {{ t('deploy.recipe.environments') }}
      </h3>
      <p class="text-text-3 text-xs">{{ t('deploy.recipe.environmentsHint') }}</p>
      <template v-for="env in store.project?.environments ?? []" :key="env.key">
        <RecipeEnvironment
          v-if="form.environments[env.key]"
          v-model:form="form.environments[env.key]!"
          :environment="env"
          :error-of="shownError"
          :default-branch="store.project?.detected.defaultBranch ?? ''"
          :releases="releases"
          @touched="touched = true"
        />
      </template>
    </CommonCard>

    <CommonMoreFold
      v-if="releases"
      v-model:open="moreOpen"
      :label="t('deploy.recipe.more')"
      data-testid="deploy.recipe.more"
    >
      <div class="grid gap-4 pt-2">
        <RecipeField
          v-model="form.shared"
          field="shared"
          kind="lines"
          :label="t('deploy.recipe.shared')"
          :hint="t('deploy.recipe.sharedHint')"
          :error="shownError('shared')"
        />
        <RecipeField
          v-for="list in ['beforeSwitch', 'afterSwitch'] as const"
          :key="list"
          v-model="form[list]"
          :field="list"
          kind="lines"
          :label="t(`deploy.recipe.${list}`)"
          :hint="t('deploy.recipe.linesHint')"
          :error="shownError(list)"
        />
      </div>
    </CommonMoreFold>

    <div class="grid gap-1">
      <div class="flex flex-wrap items-center gap-2">
        <CommonButton type="submit" size="sm" :disabled-reason="saveOff" data-testid="deploy.recipe.save">{{
          t('deploy.recipe.save')
        }}</CommonButton>
        <CommonButton
          v-if="saved"
          type="button"
          size="sm"
          variant="secondary"
          data-testid="deploy.recipe.cancel"
          @click="cancel"
          >{{ t('deploy.recipe.cancel') }}</CommonButton
        >
        <CommonButton
          v-if="touched"
          type="button"
          size="sm"
          variant="ghost"
          data-testid="deploy.recipe.reset"
          @click="reset(base)"
          >{{ t('deploy.recipe.reset') }}</CommonButton
        >
        <span class="text-text-3 text-xs" data-testid="deploy.recipe.file">{{
          t('deploy.recipe.writes', { file: PROJECT_FILE })
        }}</span>
      </div>
      <p v-if="saveOff" class="text-text-3 text-xs" data-testid="deploy.recipe.save.disabledReason">
        {{ saveOff }}
      </p>
    </div>
  </form>
</template>
