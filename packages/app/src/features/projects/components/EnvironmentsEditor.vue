<script setup lang="ts">
import {
  EnvironmentTagSchema,
  type EnvironmentTag,
  type ProjectEnvironment,
  type SafetyLadder,
} from '@suite/contracts';
import {
  CommonButton,
  CommonInput,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { Plus, Trash2 } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { environmentKey, looserEnvironments } from '../composables/environments';

// Add, rename, re-tag and remove environments (suite integration §3.3). Removing one only takes it off the list:
// whoever saves the list asks first when it had links. Given the saved list and the user's safety ladder, a tag that
// makes a saved environment less careful says so; saving asks first.
const props = defineProps<{ saved?: readonly ProjectEnvironment[]; ladder?: SafetyLadder }>();
const environments = defineModel<ProjectEnvironment[]>({ required: true });
const { t } = useI18n();
const TAGS = EnvironmentTagSchema.options;

/** Remove's tooltip (UI clarity, pass 2): what it removes, or why it's off. */
const removeTip = (environment: ProjectEnvironment): string =>
  environments.value.length === 1
    ? t('projects.environments.removeLast')
    : t('projects.environments.removeTip', { name: environment.name });

const looser = computed(
  () =>
    new Set(
      props.saved && props.ladder
        ? looserEnvironments(props.ladder, props.saved, environments.value).map((e) => e.key)
        : [],
    ),
);

function patch(index: number, change: Partial<ProjectEnvironment>): void {
  environments.value = environments.value.map((e, i) => (i === index ? { ...e, ...change } : e));
}

function add(): void {
  const name = t('projects.environments.newName');
  const key = environmentKey(
    name,
    environments.value.map((e) => e.key),
  );
  environments.value = [...environments.value, { key, name, tag: 'development' }];
}

function remove(index: number): void {
  environments.value = environments.value.filter((_, i) => i !== index);
}
</script>

<template>
  <CommonTooltipProvider :delay-duration="400">
    <div class="grid gap-2" data-testid="projects.environments.editor">
      <p class="text-text-2 text-xs" data-testid="projects.environments.tagHelp">
        {{ t('projects.environments.tagHelp') }}
      </p>
      <div
        v-for="(environment, index) in environments"
        :key="environment.key"
        class="flex flex-wrap items-center gap-2"
        :data-testid="`projects.environments.row.${environment.key}`"
      >
        <CommonInput
          :model-value="environment.name"
          class="h-8 flex-1"
          :aria-label="t('projects.environments.name')"
          :data-testid="`projects.environments.name.${environment.key}`"
          @update:model-value="(value: string | number) => patch(index, { name: String(value) })"
        />
        <CommonNativeSelect
          :model-value="environment.tag"
          class="h-8"
          :aria-label="t('projects.environments.tag')"
          :data-testid="`projects.environments.tag.${environment.key}`"
          @change="
            (event: Event) =>
              patch(index, { tag: (event.target as HTMLSelectElement).value as EnvironmentTag })
          "
        >
          <CommonNativeSelectOption v-for="tag in TAGS" :key="tag" :value="tag">{{
            t(`shell.environment.${tag}`)
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <CommonTooltip>
          <CommonTooltipTrigger as-child>
            <CommonButton
              type="button"
              size="icon-sm"
              variant="ghost"
              class="disabled:pointer-events-auto"
              :disabled="environments.length === 1"
              :aria-label="t('projects.environments.remove', { name: environment.name })"
              :data-testid="`projects.environments.remove.${environment.key}`"
              @click="remove(index)"
            >
              <Trash2 class="size-3.5" />
            </CommonButton>
          </CommonTooltipTrigger>
          <CommonTooltipContent :data-testid="`projects.environments.remove.${environment.key}.tooltip`">{{
            removeTip(environment)
          }}</CommonTooltipContent>
        </CommonTooltip>
        <p
          v-if="looser.has(environment.key)"
          class="text-warning w-full text-xs"
          :data-testid="`projects.environments.looser.${environment.key}`"
        >
          {{ t('projects.looser.warning') }}
        </p>
      </div>
      <CommonButton
        type="button"
        variant="outline"
        size="sm"
        class="justify-self-start"
        data-testid="projects.environments.add"
        @click="add"
      >
        <Plus class="size-3.5" />{{ t('projects.environments.add') }}
      </CommonButton>
    </div>
  </CommonTooltipProvider>
</template>
