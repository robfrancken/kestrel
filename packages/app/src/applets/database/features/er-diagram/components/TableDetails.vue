<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { plain } from '#app/shell/stores/workspace';
import { useShell } from '#app/shell/use-shell';
import { markerOf, shown, tableLabel } from '../composables/labels';
import type { DiagramSession } from '../composables/session';
import { relations } from '../view/navigation';

// The focused table (WP 5.8 plan §2.7): its name, schema and comment, every column with its key markers in words, and
// its keys out and in, each a button that focuses the other table. Then Open data, Open structure and Show related
// tables. Everything the canvas draws is here as text, for a screen reader and for a table too wide to draw.
const props = defineProps<{ session: DiagramSession }>();
const { t } = useI18n();
const shell = useShell();

const model = computed(() => props.session.model.value);
const table = computed(() => {
  const key = props.session.focused.value;
  return key ? (model.value?.tables.find((t) => t.key === key) ?? null) : null;
});
const nameOf = (key: string): string => {
  const other = model.value?.tables.find((t) => t.key === key);
  return other ? tableLabel(other) : '';
};
const links = computed(() => {
  const current = model.value;
  const at = table.value;
  if (!current || !at) return [];
  const all = relations(current, at.key).map((r) => ({
    ...r,
    label: `${nameOf(r.other)} (${r.edge.from.columns.map(shown).join(', ')})`,
  }));
  return [
    { title: 'erDiagram.details.keysOut', list: all.filter((r) => r.direction === 'out') },
    { title: 'erDiagram.details.keysIn', list: all.filter((r) => r.direction === 'in') },
  ];
});

function go(key: string): void {
  props.session.focus(key);
  props.session.view?.reveal(key);
}
function run(command: string): void {
  const at = table.value;
  if (!at) return;
  if (command === 'erDiagram.showRelated') void shell.commands.execute(command);
  else if (shell.commands.exists(command)) void shell.commands.execute(command, { ref: plain(at.ref) });
}
</script>

<template>
  <section
    class="flex h-full min-h-0 flex-col overflow-auto text-[12.5px]"
    :aria-label="t('erDiagram.details.label')"
    data-testid="erDiagram.details"
  >
    <p v-if="!table" class="text-text-2 p-3 text-xs">{{ t('erDiagram.details.empty') }}</p>
    <template v-else>
      <header class="border-b p-3">
        <h2 class="truncate font-semibold" translate="no" data-testid="erDiagram.details.name">
          {{ tableLabel(table) }}
        </h2>
        <p
          v-if="table.comment"
          class="text-text-2 mt-1 text-xs whitespace-pre-wrap"
          translate="no"
          data-testid="erDiagram.details.comment"
        >
          {{ shown(table.comment) }}
        </p>
      </header>
      <div class="flex flex-wrap gap-1 border-b p-2">
        <CommonButton
          size="sm"
          variant="outline"
          data-testid="erDiagram.details.open"
          @click="run('tableBrowser.open')"
        >
          {{ t('erDiagram.details.open') }}
        </CommonButton>
        <CommonButton
          size="sm"
          variant="outline"
          data-testid="erDiagram.details.structure"
          @click="run('structure.open')"
        >
          {{ t('erDiagram.details.structure') }}
        </CommonButton>
        <CommonButton
          size="sm"
          variant="outline"
          data-testid="erDiagram.details.related"
          @click="run('erDiagram.showRelated')"
        >
          {{ t('erDiagram.details.related') }}
        </CommonButton>
      </div>
      <h3 class="text-text-2 px-3 pt-3 text-xs font-medium">{{ t('erDiagram.details.columns') }}</h3>
      <ul class="px-3 py-1" data-testid="erDiagram.details.columns">
        <!-- The name over its type, so a narrow pane cuts neither: a type on the name's line pushed the name out. -->
        <li
          v-for="column in table.columns"
          :key="column.name"
          class="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-2 py-1 text-[12px]"
        >
          <span class="text-text-3 font-mono">{{
            markerOf(column) ? t(`erDiagram.marker.${markerOf(column)}`) : ''
          }}</span>
          <span class="min-w-0">
            <span class="block truncate font-mono" translate="no" :title="shown(column.name)">{{
              shown(column.name)
            }}</span>
            <span class="text-text-3 block truncate">
              <span class="font-mono" translate="no">{{ shown(column.dataType) }}</span
              >{{ column.nullable ? `, ${t('erDiagram.details.nullable')}` : '' }}
            </span>
          </span>
        </li>
      </ul>
      <template v-for="section in links" :key="section.title">
        <template v-if="section.list.length > 0">
          <h3 class="text-text-2 px-3 pt-3 text-xs font-medium">{{ t(section.title) }}</h3>
          <ul class="px-2 py-1">
            <li v-for="link in section.list" :key="link.edge.id">
              <CommonButton
                variant="ghost"
                size="sm"
                class="w-full justify-start truncate"
                translate="no"
                :data-testid="`erDiagram.details.relation.${link.edge.name}`"
                @click="go(link.other)"
              >
                {{ link.label }}
              </CommonButton>
            </li>
          </ul>
        </template>
      </template>
    </template>
  </section>
</template>
