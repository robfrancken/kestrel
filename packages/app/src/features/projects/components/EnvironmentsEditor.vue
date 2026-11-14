<script setup lang="ts">
import {
  DEFAULT_SAFETY_LADDER,
  effectivePolicy,
  EnvironmentTagSchema,
  type EnvironmentTag,
  type ProjectEnvironment,
  type SafetyLadder,
} from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonInput,
  CommonSegmented,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { Plus, Trash2 } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { environmentKey, looserEnvironments } from '../composables/environments';
import { protectionLevel, type ProtectionLevel } from '../composables/protection';

// Add, rename, re-tag and remove environments (suite integration §3.3; UI design pass v2, board ProjEnvs), one card
// each with a bar in its tag's colour: its name, the protection its tag gives under the user's safety ladder (Runs
// freely, Asks first, Read-only), Remove, and the tag as a segmented control; then a dashed "Add an environment".
// Removing one only takes it off the list: whoever saves the list asks first when it had links. Given the saved list,
// a tag that makes a saved environment less careful says so; saving asks first.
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

const tagOptions = computed(() => TAGS.map((tag) => ({ value: tag, label: t(`shell.environment.${tag}`) })));
const TONE: Record<ProtectionLevel, 'success' | 'warning' | 'danger'> = {
  free: 'success',
  asks: 'warning',
  readOnly: 'danger',
};
/** The protection a tag gives under the user's ladder (a team floor, if any, shows once saved). */
const protectionOf = (tag: EnvironmentTag): ProtectionLevel =>
  protectionLevel(
    effectivePolicy({ tag, environment: null, personal: props.ladder ?? DEFAULT_SAFETY_LADDER, floor: null }),
  );
function chooseTag(index: number, value: string): void {
  const tag = TAGS.find((each) => each === value);
  if (tag) patch(index, { tag });
}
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
    <div class="grid gap-3" data-testid="projects.environments.editor">
      <p class="text-text-2 text-xs" data-testid="projects.environments.tagHelp">
        {{ t('projects.environments.tagHelp') }}
      </p>
      <CommonCard
        v-for="(environment, index) in environments"
        :key="environment.key"
        class="flex-row gap-0 overflow-hidden p-0"
        :data-testid="`projects.environments.row.${environment.key}`"
      >
        <span
          class="w-1 shrink-0"
          :style="{ background: `var(--env-${environment.tag})` }"
          aria-hidden="true"
        />
        <div class="grid min-w-0 flex-1 gap-3 px-4 py-3.5">
          <div class="flex flex-wrap items-center gap-2">
            <CommonInput
              :model-value="environment.name"
              class="h-8 w-48 max-w-full border-0 px-1 font-semibold shadow-none"
              :aria-label="t('projects.environments.name')"
              :data-testid="`projects.environments.name.${environment.key}`"
              @update:model-value="(value: string | number) => patch(index, { name: String(value) })"
            />
            <CommonBadge
              :tone="TONE[protectionOf(environment.tag)]"
              :data-testid="`projects.environments.protection.${environment.key}`"
              >{{ t(`projects.protection.level.${protectionOf(environment.tag)}`) }}</CommonBadge
            >
            <span class="flex-1" />
            <CommonTooltip>
              <CommonTooltipTrigger as-child>
                <CommonButton
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  class="text-text-3 disabled:pointer-events-auto"
                  :disabled="environments.length === 1"
                  :aria-label="t('projects.environments.remove', { name: environment.name })"
                  :data-testid="`projects.environments.remove.${environment.key}`"
                  @click="remove(index)"
                >
                  <Trash2 class="size-3.5" />
                </CommonButton>
              </CommonTooltipTrigger>
              <CommonTooltipContent
                :data-testid="`projects.environments.remove.${environment.key}.tooltip`"
                >{{ removeTip(environment) }}</CommonTooltipContent
              >
            </CommonTooltip>
          </div>
          <CommonSegmented
            :model-value="environment.tag"
            :options="tagOptions"
            :aria-label="t('projects.environments.tag')"
            class="max-w-full flex-wrap"
            :data-testid="`projects.environments.tag.${environment.key}`"
            @update:model-value="(value) => chooseTag(index, value)"
          />
          <p
            v-if="looser.has(environment.key)"
            class="text-warning text-xs"
            :data-testid="`projects.environments.looser.${environment.key}`"
          >
            {{ t('projects.looser.warning') }}
          </p>
        </div>
      </CommonCard>
      <button
        type="button"
        class="border-line-strong text-text-2 hover:bg-surface-2 hover:text-text focus-visible:ring-ring flex h-14 items-center justify-center gap-2 rounded-[14px] border border-dashed text-sm font-medium outline-none focus-visible:ring-2"
        data-testid="projects.environments.add"
        @click="add"
      >
        <Plus class="size-4" aria-hidden="true" />{{ t('projects.environments.add') }}
      </button>
    </div>
  </CommonTooltipProvider>
</template>
