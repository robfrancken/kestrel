<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { QueryTab } from '#app/applets/database/features/query/composables/tab-controller';
import { fileHome } from '../home';
import { tildePath } from '../paths';

// The thin bar under a file tab's toolbar (database 1.x §6.1): where the file is, and its encoding and line endings
// ("UTF-8 · LF"), which a save keeps.
const props = defineProps<{ tab: QueryTab }>();
const { t } = useI18n();
const file = computed(() => props.tab.file.current());
</script>

<template>
  <div
    v-if="file"
    class="bg-surface-2 text-text-2 border-line flex items-center gap-3 border-b px-3 py-0.5 text-xs"
    :aria-label="t('query.file.bar.label')"
    role="group"
    data-testid="query.file.bar"
  >
    <span class="min-w-0 flex-1 truncate" :title="file.path" data-testid="query.file.bar.path">
      {{ tildePath(file.path, fileHome()) }}
    </span>
    <span class="shrink-0" data-testid="query.file.bar.format">
      {{
        t('query.file.bar.format', {
          encoding: t(`query.file.encoding.${file.encoding}`),
          eol: t(`query.file.eol.${file.eol}`),
        })
      }}
    </span>
  </div>
</template>
