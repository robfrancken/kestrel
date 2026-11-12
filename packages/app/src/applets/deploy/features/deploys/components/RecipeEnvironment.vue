<script setup lang="ts">
import { CommonLabel, CommonNativeSelect, CommonNativeSelectOption, CommonSwitch } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { EnvironmentForm } from '../composables/recipe-form';
import RecipeField from './RecipeField.vue';

// One environment of the Recipe form (deploy applet design §4.1 "Recipe", deploy Phase 2 plan §3.4, §3.7): where it
// deploys (path and branch), then, under a disclosure, its Servers, site, workers, scheduler and cron, each list one
// entry per line. The Server page applies the site, workers and cron from here; the worker and cron command lines run
// on the Server as the recipe's do, so this machine approves them with the recipe. Deploys never apply them, which the
// disclosure says first (UI clarity audit 38). With the zero-downtime strategy, a second disclosure holds what the
// environment overrides of the recipe (WP 15.5): its build and switch commands and its health check, each empty for
// the recipe's.
const props = defineProps<{
  environment: { key: string; name: string };
  errorOf: (field: string) => string | undefined;
  defaultBranch: string;
  /** The zero-downtime strategy, whose build, switch and health check an environment can override. */
  releases: boolean;
}>();
/** The environment's entry of the parent's reactive draft, edited in place. */
const form = defineModel<EnvironmentForm>('form', { required: true });
const emit = defineEmits<{ touched: [] }>();
const { t } = useI18n();

const key = computed(() => props.environment.key);
/** Open from the start when the project file says anything here, or a field is wrong. */
const open = computed(
  () =>
    form.value.servers !== '' ||
    form.value.siteOn ||
    form.value.workers !== '' ||
    form.value.schedule ||
    form.value.cron !== '' ||
    ['servers', 'workers', 'cron'].some((list) => props.errorOf(`${list}.${key.value}`) !== undefined),
);

const OVERRIDE_LISTS = ['build', 'beforeSwitch', 'afterSwitch'] as const;
const HEALTH_FIELDS = ['healthUrl', 'healthStatus', 'healthTimeout'] as const;
/** Open from the start when the environment overrides anything, or an override is wrong. */
const overridesOpen = computed(() => {
  const overrides = form.value.overrides;
  return (
    overrides.health !== 'recipe' ||
    OVERRIDE_LISTS.some((list) => overrides[list] !== '') ||
    [...OVERRIDE_LISTS, ...HEALTH_FIELDS].some((field) => props.errorOf(`overrides.${key.value}.${field}`))
  );
});

function toggle(field: 'siteOn' | 'tls' | 'schedule', on: boolean): void {
  form.value[field] = on;
  emit('touched');
}
</script>

<template>
  <div class="grid gap-3" :data-testid="`deploy.recipe.env.${key}`">
    <div class="grid gap-3 sm:grid-cols-[8rem_minmax(0,2fr)_minmax(0,1fr)]">
      <span class="text-text pt-6 text-xs font-medium">{{ environment.name }}</span>
      <RecipeField
        v-model="form.path"
        :field="`env.${key}.path`"
        :label="t('deploy.recipe.path')"
        :placeholder="t('deploy.recipe.pathPlaceholder')"
        :error="errorOf(`environments.${key}.path`)"
      />
      <RecipeField
        v-model="form.branch"
        :field="`env.${key}.branch`"
        :label="t('deploy.recipe.branch')"
        :placeholder="defaultBranch"
        :error="errorOf(`environments.${key}.branch`)"
      />
    </div>
    <details class="group sm:ml-[8.75rem]" :open="open">
      <summary
        class="text-text-2 focus-visible:ring-ring cursor-pointer rounded text-xs font-medium outline-none focus-visible:ring-2"
        :data-testid="`deploy.recipe.env.${key}.more`"
      >
        {{ t('deploy.recipe.serverSettings') }}
      </summary>
      <div class="grid gap-3 pt-2">
        <p class="text-text-3 text-xs" :data-testid="`deploy.recipe.env.${key}.applyHint`">
          {{ t('deploy.recipe.serverSettingsHint') }}
        </p>
        <RecipeField
          v-model="form.servers"
          :field="`servers.${key}`"
          kind="lines"
          :label="t('deploy.recipe.servers')"
          :hint="t('deploy.recipe.serversHint')"
          :error="errorOf(`servers.${key}`)"
        />
        <label class="flex items-center gap-2 text-xs">
          <CommonSwitch
            :model-value="form.siteOn"
            :data-testid="`deploy.recipe.site.${key}`"
            @update:model-value="toggle('siteOn', $event)"
          />
          {{ t('deploy.recipe.siteOn') }}
        </label>
        <div v-if="form.siteOn" class="grid gap-3 sm:grid-cols-[minmax(0,2fr)_6rem_7rem]">
          <RecipeField
            v-model="form.domains"
            :field="`site.${key}.domains`"
            kind="lines"
            :label="t('deploy.recipe.domains')"
            :hint="t('deploy.recipe.domainsHint')"
            :error="errorOf(`site.${key}.domains`)"
          />
          <RecipeField
            v-model="form.sitePhp"
            :field="`site.${key}.php`"
            :label="t('deploy.recipe.php')"
            :placeholder="t('deploy.recipe.sitePhpPlaceholder')"
            :error="errorOf(`site.${key}.php`)"
          />
          <RecipeField
            v-model="form.bodySize"
            :field="`site.${key}.bodySize`"
            :label="t('deploy.recipe.bodySize')"
            placeholder="64m"
            :error="errorOf(`site.${key}.bodySize`)"
          />
          <label class="col-span-full flex items-center gap-2 text-xs">
            <CommonSwitch
              :model-value="form.tls"
              :data-testid="`deploy.recipe.site.${key}.tls`"
              @update:model-value="toggle('tls', $event)"
            />
            {{ t('deploy.recipe.tls') }}
          </label>
        </div>
        <RecipeField
          v-model="form.workers"
          :field="`workers.${key}`"
          kind="lines"
          :label="t('deploy.recipe.workers')"
          :hint="t('deploy.recipe.workersHint')"
          :error="errorOf(`workers.${key}`)"
        />
        <label class="flex items-center gap-2 text-xs">
          <CommonSwitch
            :model-value="form.schedule"
            :data-testid="`deploy.recipe.schedule.${key}`"
            @update:model-value="toggle('schedule', $event)"
          />
          {{ t('deploy.recipe.schedule') }}
        </label>
        <RecipeField
          v-model="form.cron"
          :field="`cron.${key}`"
          kind="lines"
          :label="t('deploy.recipe.cron')"
          :hint="t('deploy.recipe.cronHint')"
          :error="errorOf(`cron.${key}`)"
        />
      </div>
    </details>
    <details v-if="releases" class="group sm:ml-[8.75rem]" :open="overridesOpen">
      <summary
        class="text-text-2 focus-visible:ring-ring cursor-pointer rounded text-xs font-medium outline-none focus-visible:ring-2"
        :data-testid="`deploy.recipe.env.${key}.overrides`"
      >
        {{ t('deploy.recipe.overrides', { environment: environment.name }) }}
      </summary>
      <div class="grid gap-3 pt-2">
        <p class="text-text-3 text-xs">{{ t('deploy.recipe.overridesHint') }}</p>
        <RecipeField
          v-for="list in OVERRIDE_LISTS"
          :key="list"
          v-model="form.overrides[list]"
          :field="`overrides.${key}.${list}`"
          kind="lines"
          :label="t(`deploy.recipe.${list}`)"
          :hint="t('deploy.recipe.overrideHint')"
          :error="errorOf(`overrides.${key}.${list}`)"
        />
        <div class="grid content-start gap-1">
          <CommonLabel
            :for="`deploy-recipe-overrides-${key}-health`"
            class="text-text-2 text-xs font-medium"
            >{{ t('deploy.recipe.health') }}</CommonLabel
          >
          <CommonNativeSelect
            :id="`deploy-recipe-overrides-${key}-health`"
            v-model="form.overrides.health"
            class="h-8 text-xs"
            :data-testid="`deploy.recipe.overrides.${key}.health`"
          >
            <CommonNativeSelectOption
              v-for="health in ['recipe', 'off', 'on']"
              :key="health"
              :value="health"
              >{{ t(`deploy.recipe.healthOverride.${health}`) }}</CommonNativeSelectOption
            >
          </CommonNativeSelect>
        </div>
        <div v-if="form.overrides.health === 'on'" class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_9rem]">
          <RecipeField
            v-model="form.overrides.healthUrl"
            :field="`overrides.${key}.healthUrl`"
            :label="t('deploy.recipe.healthUrl')"
            :hint="t('deploy.recipe.healthUrlHint')"
            :error="errorOf(`overrides.${key}.healthUrl`)"
          />
          <RecipeField
            v-model="form.overrides.healthStatus"
            :field="`overrides.${key}.healthStatus`"
            kind="number"
            :label="t('deploy.recipe.healthStatus')"
            :error="errorOf(`overrides.${key}.healthStatus`)"
          />
          <RecipeField
            v-model="form.overrides.healthTimeout"
            :field="`overrides.${key}.healthTimeout`"
            kind="number"
            :label="t('deploy.recipe.healthTimeout')"
            :error="errorOf(`overrides.${key}.healthTimeout`)"
          />
        </div>
      </div>
    </details>
  </div>
</template>
