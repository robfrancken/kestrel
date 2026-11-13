<script setup lang="ts">
import type { TableStructure } from '@suite/contracts';
import { CommonMoreFold } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useT } from '../composables/context';
import { columnDefault, columnType, indexColumns, referencedBy } from '../composables/words';
import ConstraintsSection from './sections/ConstraintsSection.vue';
import DdlSection from './sections/DdlSection.vue';
import InfoSection from './sections/InfoSection.vue';
import TriggersSection from './sections/TriggersSection.vue';

// A table's structure, read in words (UI-15, board NebStructure): its columns (the type naming its key or what it
// points at, "Empty allowed", the default), its indexes, and the tables that point here, as rows with hairline
// dividers. Checks, triggers, the CREATE statement and the engine's details fold under "More". Views show their
// columns, with the definition and details in the fold. Changing anything is "Change the structure…" in the header.
const props = defineProps<{ structure: TableStructure; ddl: string; relation: boolean }>();
const { locale: i18nLocale } = useI18n();
const t = useT();
const locale = computed(() => i18nLocale.value);

const indexes = computed(() => props.structure.indexes);
const triggers = computed(() => props.structure.triggers.length);
const triggersText = computed(() => {
  if (triggers.value === 0) return t('structure.overview.noTriggers');
  return triggers.value === 1
    ? t('structure.overview.triggersOne')
    : t('structure.overview.triggers', { count: triggers.value });
});
const hasRules = computed(() => props.structure.checks.length > 0 || props.structure.uniques.length > 0);
</script>

<template>
  <div class="flex max-w-[52rem] flex-col gap-6" data-testid="structure.overview">
    <section :aria-label="t('structure.overview.columns')" data-testid="structure.overview.columns">
      <h3 class="text-text-3 mb-1 text-sm font-medium">{{ t('structure.overview.columns') }}</h3>
      <div class="text-text-3 grid grid-cols-[26%_34%_18%_22%] py-1.5 text-xs" aria-hidden="true">
        <span>{{ t('structure.overview.column') }}</span>
        <span>{{ t('structure.overview.type') }}</span>
        <span>{{ t('structure.overview.emptyAllowed') }}</span>
        <span>{{ t('structure.overview.default') }}</span>
      </div>
      <dl class="divide-line-faint divide-y">
        <div
          v-for="column in structure.columns"
          :key="column.name"
          class="grid min-h-11 grid-cols-[26%_34%_18%_22%] items-center py-1.5"
          :data-testid="`structure.column.${column.name}`"
          :data-type="column.dataType"
          :data-generated="column.generated ? 'true' : 'false'"
        >
          <dt class="truncate pr-3 font-medium" translate="no">{{ column.name }}</dt>
          <dd class="truncate pr-3" translate="no" :title="columnType(column, structure, t)">
            <span class="sr-only">{{ t('structure.overview.type') }}: </span>{{ columnType(column, structure, t) }}
          </dd>
          <dd>
            <span class="sr-only">{{ t('structure.overview.emptyAllowed') }}: </span
            >{{ column.nullable ? t('structure.columns.yes') : t('structure.columns.no') }}
          </dd>
          <dd class="text-text-2 truncate" translate="no" :title="columnDefault(column, t)">
            <span class="sr-only">{{ t('structure.overview.default') }}: </span>{{ columnDefault(column, t) }}
          </dd>
        </div>
      </dl>
    </section>

    <section
      v-if="relation"
      :aria-label="t('structure.overview.indexes')"
      data-testid="structure.overview.indexes"
    >
      <h3 class="text-text-3 mb-1 text-sm font-medium">{{ t('structure.overview.indexes') }}</h3>
      <p v-if="indexes.length === 0" class="text-text-2">{{ t('structure.overview.noIndexes') }}</p>
      <ul v-else class="divide-line-faint divide-y">
        <li
          v-for="index in indexes"
          :key="index.name"
          class="flex min-h-11 items-center justify-between gap-4 py-1.5"
          :data-testid="`structure.overview.index.${index.name}`"
        >
          <span class="truncate" translate="no">{{ index.name }}</span>
          <span class="text-text-2 truncate text-sm" translate="no">{{ indexColumns(index, t, locale) }}</span>
        </li>
      </ul>
    </section>

    <section
      v-if="relation"
      :aria-label="t('structure.overview.referencedBy')"
      data-testid="structure.overview.referencedBy"
    >
      <h3 class="text-text-3 mb-1 text-sm font-medium">{{ t('structure.overview.referencedBy') }}</h3>
      <p class="text-text-2" translate="no">{{ referencedBy(structure, t, locale) }}</p>
    </section>

    <p v-if="relation" class="text-text-3 text-sm" data-testid="structure.overview.triggers">{{ triggersText }}</p>

    <CommonMoreFold
      :label="relation ? t('structure.overview.more') : t('structure.overview.moreView')"
      data-testid="structure.overview.more"
    >
      <div class="flex flex-col gap-5">
        <section v-if="relation && hasRules" :aria-label="t('structure.overview.checks')">
          <h3 class="text-text-3 mb-1 text-sm font-medium">{{ t('structure.overview.checks') }}</h3>
          <ConstraintsSection :structure="structure" :editor="null" />
        </section>
        <section v-if="relation && triggers > 0" :aria-label="t('structure.section.triggers')">
          <h3 class="text-text-3 mb-1 text-sm font-medium">{{ t('structure.section.triggers') }}</h3>
          <TriggersSection :structure="structure" />
        </section>
        <section :aria-label="t('structure.overview.definition')" class="h-64">
          <h3 class="text-text-3 mb-1 text-sm font-medium">{{ t('structure.overview.definition') }}</h3>
          <DdlSection :sql="ddl" />
        </section>
        <section :aria-label="t('structure.overview.details')">
          <h3 class="text-text-3 mb-1 text-sm font-medium">{{ t('structure.overview.details') }}</h3>
          <InfoSection :structure="structure" :editor="null" />
        </section>
      </div>
    </CommonMoreFold>
  </div>
</template>
