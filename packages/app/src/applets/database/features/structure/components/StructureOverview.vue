<script setup lang="ts">
import type { TableStructure } from '@suite/contracts';
import {
  CommonBadge,
  CommonCard,
  CommonChip,
  CommonIconTile,
  CommonListCard,
  CommonListRow,
  CommonMoreFold,
} from '@suite/ui-kit';
import { Check, KeyRound, Layers, Link2, Minus } from '@lucide/vue';
import { computed } from 'vue';

import { useT } from '../composables/context';
import { columnDefault, indexParts, referenceOf } from '../composables/words';
import ConstraintsSection from './sections/ConstraintsSection.vue';
import DdlSection from './sections/DdlSection.vue';
import InfoSection from './sections/InfoSection.vue';
import TriggersSection from './sections/TriggersSection.vue';

// A table's structure (UI-15; UI-27, board NebStructure): a Columns card as a table (a key or link tile on key columns,
// the type in mono in the code accent, a "Primary key" badge or a chip for what a foreign key points at, a tick where
// empty is allowed, the default as a mono chip), then two list cards: Indexes (their columns as chips, Unique as a
// badge) and the tables pointing here. Checks, triggers, the CREATE statement and the engine's details fold under
// "More". Views show their columns, with the definition and details in the fold. Changing anything is "Change the
// structure…" in the header.
const props = defineProps<{ structure: TableStructure; ddl: string; relation: boolean }>();
const t = useT();

const indexes = computed(() => props.structure.indexes);
const triggers = computed(() => props.structure.triggers.length);
const triggersText = computed(() => {
  if (triggers.value === 0) return t('structure.overview.noTriggers');
  return triggers.value === 1
    ? t('structure.overview.triggersOne')
    : t('structure.overview.triggers', { count: triggers.value });
});
const hasRules = computed(() => props.structure.checks.length > 0 || props.structure.uniques.length > 0);
const columns = computed(() =>
  props.structure.columns.map((column) => ({
    column,
    reference: referenceOf(column, props.structure),
    defaultText: columnDefault(column, t),
  })),
);
</script>

<template>
  <div class="flex max-w-[60rem] flex-col gap-4" data-testid="structure.overview">
    <CommonCard class="gap-0 px-1.5 py-3" data-testid="structure.overview.columns">
      <h2 class="text-text m-0 px-3 pt-1 pb-2 text-sm font-semibold">
        {{ t('structure.overview.columns')
        }}<span class="text-text-3 ml-1.5 font-normal">{{ structure.columns.length }}</span>
      </h2>
      <table class="w-full table-fixed border-collapse text-left">
        <thead class="text-text-3 text-xs">
          <tr>
            <th class="w-[30%] px-3 py-2 font-normal">{{ t('structure.overview.column') }}</th>
            <th class="w-[24%] px-3 py-2 font-normal">{{ t('structure.overview.type') }}</th>
            <th class="w-[22%] px-3 py-2 font-normal">{{ t('structure.overview.key') }}</th>
            <th class="w-[10%] px-3 py-2 font-normal">{{ t('structure.overview.empty') }}</th>
            <th class="px-3 py-2 font-normal">{{ t('structure.overview.default') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="{ column, reference, defaultText } in columns"
            :key="column.name"
            class="border-line-faint border-t"
            :data-testid="`structure.column.${column.name}`"
            :data-type="column.dataType"
            :data-generated="column.generated ? 'true' : 'false'"
          >
            <th scope="row" class="px-3 py-2 font-normal">
              <span class="flex min-w-0 items-center gap-2.5">
                <CommonIconTile v-if="column.isPrimaryKey" :size="30" tone="warning"
                  ><KeyRound aria-hidden="true"
                /></CommonIconTile>
                <CommonIconTile v-else-if="reference" :size="30" applet="database"
                  ><Link2 aria-hidden="true"
                /></CommonIconTile>
                <span v-else class="w-[30px] shrink-0" aria-hidden="true" />
                <span class="truncate font-mono" translate="no">{{ column.name }}</span>
              </span>
            </th>
            <td
              class="text-applet-code truncate px-3 py-2 font-mono text-xs"
              translate="no"
              :title="column.dataType"
            >
              {{ column.dataType }}
            </td>
            <td class="px-3 py-2">
              <CommonBadge v-if="column.isPrimaryKey" tone="warning" :dot="false">{{
                t('structure.overview.primaryKey')
              }}</CommonBadge>
              <CommonChip v-else-if="reference" mono translate="no">{{
                t('structure.overview.pointsAt', { target: reference })
              }}</CommonChip>
            </td>
            <td class="px-3 py-2">
              <Check v-if="column.nullable" class="text-success size-4" aria-hidden="true" />
              <Minus v-else class="text-text-3 size-4" aria-hidden="true" />
              <span class="sr-only">{{
                column.nullable ? t('structure.overview.emptyAllowed') : t('structure.overview.required')
              }}</span>
            </td>
            <td class="min-w-0 px-3 py-2">
              <CommonChip
                v-if="defaultText"
                mono
                class="max-w-full truncate"
                translate="no"
                :title="defaultText"
                >{{ defaultText }}</CommonChip
              >
            </td>
          </tr>
        </tbody>
      </table>
    </CommonCard>

    <div v-if="relation" class="grid gap-4 md:grid-cols-2">
      <CommonListCard
        :title="t('structure.overview.indexes')"
        :count="indexes.length"
        data-testid="structure.overview.indexes"
      >
        <p v-if="indexes.length === 0" class="text-text-2 m-0 px-3 py-2">
          {{ t('structure.overview.noIndexes') }}
        </p>
        <ul v-else class="m-0 list-none p-0">
          <li v-for="index in indexes" :key="index.name">
            <CommonListRow :data-testid="`structure.overview.index.${index.name}`">
              <template #lead
                ><CommonIconTile :size="30"><Layers aria-hidden="true" /></CommonIconTile
              ></template>
              <template #title
                ><span class="font-mono" translate="no">{{ index.name }}</span></template
              >
              <template #meta>
                <span class="flex flex-wrap gap-1">
                  <CommonChip v-for="part in indexParts(index)" :key="part" mono translate="no">{{
                    part
                  }}</CommonChip>
                </span>
              </template>
              <template v-if="index.unique" #trailing>
                <CommonBadge tone="info" :dot="false">{{ t('structure.overview.unique') }}</CommonBadge>
              </template>
            </CommonListRow>
          </li>
        </ul>
      </CommonListCard>
      <CommonListCard
        :title="t('structure.overview.referencedBy')"
        :count="structure.referencedBy.length"
        data-testid="structure.overview.referencedBy"
      >
        <p v-if="structure.referencedBy.length === 0" class="text-text-2 m-0 px-3 py-2">
          {{ t('structure.words.referencedByNone') }}
        </p>
        <ul v-else class="m-0 list-none p-0">
          <li v-for="from in structure.referencedBy" :key="from.name">
            <CommonListRow>
              <template #lead
                ><CommonIconTile :size="30" applet="database"><Link2 aria-hidden="true" /></CommonIconTile
              ></template>
              <template #title
                ><span class="font-mono" translate="no">{{
                  `${from.table}.${from.columns.join(', ')}`
                }}</span></template
              >
            </CommonListRow>
          </li>
        </ul>
      </CommonListCard>
    </div>

    <p v-if="relation" class="text-text-3 text-sm" data-testid="structure.overview.triggers">
      {{ triggersText }}
    </p>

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
