<script setup lang="ts">
import type { Site, SitesProjectSection } from '@suite/contracts';
import { Check, Container, Cpu, Plus, Share2, X } from '@lucide/vue';
import { CommonButton, CommonCard, CommonListCard } from '@suite/ui-kit';
import { computed, onMounted, reactive, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { argvText, formErrors, fromForm, toForm, type RecipeForm } from '../composables/recipe-form';
import { commandLine } from '../composables/view';
import { PROJECT_FILE, useRecipeStore } from '../stores/recipe';
import AddProcessForm from './AddProcessForm.vue';
import RecipeBranchFields from './RecipeBranchFields.vue';
import RecipeInput from './RecipeInput.vue';
import RecipeProcessRow from './RecipeProcessRow.vue';
import RecipeStatus from './RecipeStatus.vue';

// The Recipe tab (local sites design §4.3, §10.1, §11.1, SITES-11; UI design pass v2, board OutRecipe): under a blue
// "saved in the project file" strip, the project file's `sites` section as a form in cards (runtimes, processes,
// services, a branch's database), validated inline by the contract's schema, and Write project file, which names the
// file it writes and never commits.
// Without a section the form starts from the suggestion, with the files it came from. The commands main's box will
// ask about show as text above the form. A site without a Project has no recipe: its own processes are in Settings.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const recipe = useRecipeStore();

const state = computed(() => (recipe.siteId === props.site.id ? recipe.state : null));
const editable = computed(() => state.value?.state === 'ok' || state.value?.state === 'absent');
const suggestion = computed(() => (state.value?.state === 'absent' ? recipe.suggestion : null));
/** The section the form edits: the file's, else the suggestion's. */
const base = computed(
  (): SitesProjectSection | null => state.value?.section ?? suggestion.value?.section ?? null,
);

const form = reactive<RecipeForm>(toForm(null));
const touched = shallowRef(false);
const saving = shallowRef(false);
const adding = shallowRef(false);

function reset(): void {
  Object.assign(form, toForm(base.value));
  touched.value = false;
  adding.value = false;
}
// Again only when the section itself changes: a re-read with the same content keeps the user's edits.
watch(() => JSON.stringify(base.value), reset, { immediate: true });
// The file can change outside {brand} (a pull, an editor): read it again whenever the tab is shown.
onMounted(() => void recipe.load(props.site.id));
watch(
  () => [props.site.id, state.value?.state] as const,
  ([siteId, read]) => {
    if (read === 'absent') void recipe.suggest(siteId);
  },
  { immediate: true },
);

const errors = computed(() => formErrors(form, base.value));
const valid = computed(() => Object.keys(errors.value).length === 0);
// Why Save is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const saveWhy = computed(() => {
  if (saving.value) return t('sites.recipe.why.saving');
  return touched.value && !valid.value ? t('sites.recipe.why.invalid') : undefined;
});
const shownError = (field: string): string | undefined => (touched.value ? errors.value[field] : undefined);

/** Processes detection found that the form doesn't name: they run as detected, and Remove turns one off. */
const detected = computed(() => props.site.processes.filter((process) => process.origin === 'detected'));
const unnamed = computed(() =>
  detected.value.filter((process) => !form.processes.some((row) => row.key === process.key)),
);

function edited(): void {
  touched.value = true;
}

function removeRow(index: number): void {
  const row = form.processes[index];
  if (!row) return;
  // A detected process stays off only while the file says null; any other key just leaves the file.
  if (detected.value.some((process) => process.key === row.key)) row.removed = true;
  else form.processes.splice(index, 1);
  edited();
}

function turnOff(key: string): void {
  form.processes.push({ key, run: '', port: false, manual: false, removed: true });
  edited();
}

function restore(index: number): void {
  form.processes.splice(index, 1);
  edited();
}

function addProcess(process: { key: string; argv: string[]; port: boolean }): void {
  form.processes.push({
    key: process.key,
    run: argvText(process.argv),
    port: process.port,
    manual: false,
    removed: false,
  });
  adding.value = false;
  edited();
}

async function save(): Promise<void> {
  touched.value = true;
  if (!valid.value || saving.value) return;
  saving.value = true;
  const saved = await recipe.save(props.site, fromForm(form, base.value));
  saving.value = false;
  if (saved) touched.value = false;
}
</script>

<template>
  <div class="grid content-start gap-4 px-8 py-4" data-testid="sites.recipe">
    <p
      v-if="editable"
      class="bg-info-soft text-info inline-flex items-center gap-2 justify-self-start rounded-[10px] px-3 py-2 text-xs font-medium"
      data-testid="sites.recipe.intro"
    >
      <Share2 class="size-3.5 shrink-0" aria-hidden="true" />
      {{ t('sites.recipe.intro', { site: site.name }) }}
    </p>
    <RecipeStatus :state="state" :suggestion="suggestion" />

    <form v-if="editable" class="grid gap-4" novalidate @submit.prevent="save" @input="edited">
      <CommonCard class="gap-3 px-5 py-4" role="group" aria-labelledby="sites-recipe-runtime">
        <h3 id="sites-recipe-runtime" class="text-text flex items-center gap-2 text-sm font-semibold">
          <Cpu class="text-text-3 size-4" aria-hidden="true" />
          {{ t('sites.recipe.runtime') }}
        </h3>
        <div class="grid gap-3 sm:grid-cols-3">
          <RecipeInput
            v-model="form.php"
            field="php"
            :label="t('sites.recipe.php')"
            :placeholder="t('sites.recipe.phpPlaceholder')"
            :error="shownError('php')"
          />
          <RecipeInput
            v-model="form.node"
            field="node"
            :label="t('sites.recipe.node')"
            :placeholder="t('sites.recipe.nodePlaceholder')"
            :error="shownError('node')"
          />
          <RecipeInput
            v-model="form.docroot"
            field="docroot"
            :label="t('sites.recipe.docroot')"
            :placeholder="t('sites.recipe.docrootPlaceholder')"
            :error="shownError('docroot')"
          />
        </div>
      </CommonCard>

      <CommonListCard :title="t('sites.recipe.processes')" :count="form.processes.length + unnamed.length">
        <template v-if="!adding" #action>
          <CommonButton
            type="button"
            size="xs"
            variant="ghost"
            class="text-text-2"
            data-testid="sites.recipe.addProcess"
            @click="adding = true"
          >
            <Plus class="size-3.5" aria-hidden="true" />
            {{ t('sites.process.addTitle') }}
          </CommonButton>
        </template>
        <p class="text-text-3 px-3 pb-1 text-xs">{{ t('sites.recipe.processesHint') }}</p>
        <!-- One column no wider than the card, so a long command truncates instead of running past its edge. -->
        <ul class="divide-line-faint grid grid-cols-1 divide-y px-3">
          <RecipeProcessRow
            v-for="(row, index) in form.processes"
            :key="row.key"
            v-model:run="row.run"
            v-model:port="row.port"
            v-model:manual="row.manual"
            :process-key="row.key"
            :removed="row.removed"
            :error="shownError(`processes.${row.key}.run`)"
            @update:port="edited"
            @update:manual="edited"
            @remove="removeRow(index)"
            @restore="restore(index)"
          />
          <li
            v-for="process in unnamed"
            :key="`detected-${process.key}`"
            class="flex items-center gap-3 py-1.5 text-xs"
            :data-testid="`sites.recipe.process.${process.key}`"
          >
            <span class="text-text-2 w-28 shrink-0 truncate font-mono">{{ process.key }}</span>
            <span
              class="text-text-3 min-w-0 flex-1 truncate font-mono"
              :title="commandLine(process.argv, null)"
              >{{ commandLine(process.argv, null) }}</span
            >
            <span class="text-text-3 shrink-0">{{ t('sites.recipe.detected') }}</span>
            <CommonButton
              type="button"
              size="icon-sm"
              variant="ghost"
              :aria-label="t('sites.recipe.turnOff', { key: process.key })"
              :title="t('sites.recipe.turnOff', { key: process.key })"
              :data-testid="`sites.recipe.process.${process.key}.remove`"
              @click="turnOff(process.key)"
            >
              <X class="size-3.5" aria-hidden="true" />
            </CommonButton>
          </li>
        </ul>
        <AddProcessForm
          v-if="adding"
          class="mx-3 mt-2"
          test-prefix="sites.recipe"
          :taken="form.processes.map((row) => row.key)"
          @add="addProcess"
          @cancel="adding = false"
        />
      </CommonListCard>

      <CommonCard class="gap-3 px-5 py-4" role="group" aria-labelledby="sites-recipe-services">
        <h3 id="sites-recipe-services" class="text-text flex items-center gap-2 text-sm font-semibold">
          <Container class="text-text-3 size-4" aria-hidden="true" />
          {{ t('sites.recipe.services.title') }}
        </h3>
        <div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <RecipeInput
            v-model="form.compose"
            field="services.compose"
            :label="t('sites.recipe.services.compose')"
            :placeholder="t('sites.recipe.services.composePlaceholder')"
            :error="shownError('services.compose')"
          />
          <RecipeInput
            v-model="form.start"
            field="services.start"
            :label="t('sites.recipe.services.start')"
            :hint="t('sites.recipe.services.startHint')"
            :error="shownError('services.start')"
          />
        </div>
      </CommonCard>

      <CommonCard class="px-5 py-4">
        <RecipeBranchFields
          v-model:database="form.database"
          v-model:setup="form.setup"
          v-model:build="form.build"
          v-model:env="form.env"
          :error="shownError"
          @edited="edited"
        />
      </CommonCard>

      <p v-if="shownError('section')" class="text-danger text-xs" data-testid="sites.recipe.section.error">
        {{ t(shownError('section') ?? '') }}
      </p>
      <div class="flex flex-wrap items-center gap-2">
        <CommonButton type="submit" :disabled-reason="saveWhy" data-testid="sites.recipe.save">
          <Check class="size-3.5" aria-hidden="true" />
          {{ t('sites.recipe.save') }}
        </CommonButton>
        <CommonButton
          v-if="touched"
          type="button"
          size="sm"
          variant="ghost"
          data-testid="sites.recipe.reset"
          @click="reset"
          >{{ t('sites.recipe.reset') }}</CommonButton
        >
        <span class="text-text-3 text-xs" data-testid="sites.recipe.file">{{
          t('sites.recipe.writes', { file: PROJECT_FILE })
        }}</span>
      </div>
    </form>
  </div>
</template>
