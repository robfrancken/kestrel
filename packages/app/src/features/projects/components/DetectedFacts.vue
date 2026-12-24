<script setup lang="ts">
import type { ProjectFacts } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

// What detection found in the folder (suite integration §3.1), under the Project page's "More" fold, which names it.
// Read-only; the .env suggestion is the page's notice. A PHP folder that isn't Laravel is plain PHP (spec 02 §5.ch).
const props = defineProps<{ facts: ProjectFacts }>();
const { t } = useI18n();
const framework = computed(() =>
  props.facts.laravel ? t('projects.facts.laravel') : props.facts.php ? t('projects.facts.plainPhp') : null,
);
const rows = computed(() =>
  [
    framework.value ? { key: 'framework', value: framework.value } : null,
    props.facts.phpConstraint ? { key: 'php', value: props.facts.phpConstraint } : null,
    props.facts.nodeEngines ? { key: 'node', value: props.facts.nodeEngines } : null,
    props.facts.gitRemote ? { key: 'gitRemote', value: props.facts.gitRemote } : null,
    props.facts.defaultBranch ? { key: 'defaultBranch', value: props.facts.defaultBranch } : null,
  ].filter((row) => row !== null),
);
</script>

<template>
  <section class="grid gap-1.5" data-testid="projects.facts">
    <p v-if="rows.length === 0" class="text-text-2 text-xs">{{ t('projects.facts.none') }}</p>
    <dl v-else class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
      <template v-for="row in rows" :key="row.key">
        <dt class="text-text-2">{{ t(`projects.facts.${row.key}`) }}</dt>
        <dd class="truncate font-mono" translate="no" :data-testid="`projects.facts.${row.key}`">
          {{ row.value }}
        </dd>
      </template>
    </dl>
  </section>
</template>
