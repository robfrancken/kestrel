<script setup lang="ts">
import {
  CommonButton,
  CommonIconTile,
  CommonNotice,
  CommonPageHeader,
  CommonStatusLine,
  CommonResizableHandle,
  CommonResizablePanel,
  CommonResizablePanelGroup,
  CommonSpinner,
  CommonStatTile,
  CommonBadge,
  CommonChip,
  CommonListCard,
  CommonListRow,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
} from '@suite/ui-kit';
import { ArrowLeftRight, Code, Minus, Pencil, Plus } from '@lucide/vue';
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { dialectOf } from '#app/shared/dialect';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell } from '#app/shell/use-shell';
import { createSession } from '../composables/session';
import { toggled } from '../composables/tree-model';
import { useSchemaDiffStore } from '../stores/diff';
import type { SchemaDiffPayload, ScopeChoice } from '../types';
import DdlDiff from './DdlDiff.vue';
import DiffTree from './DiffTree.vue';
import OptionsPopover from './OptionsPopover.vue';
import ReviewDialog from './ReviewDialog.vue';
import ScopePicker from './ScopePicker.vue';
import ScriptPane from './ScriptPane.vue';

// The Schema diff tab (WP 5.12 §2.7; UI-15, board NebDiff): the page header ("staging-shop compared with prod-eu", the
// differences in words, Swap sides and Compare), the two pickers and the options under it, then the difference tree
// (what the script does to the target, in words, coloured by risk), the focused difference's definitions, and the
// script for the checked ones, opened in a query tab on the target or run with Apply behind a review.
const props = defineProps<{ tab: { id: string; payload: SchemaDiffPayload } }>();
const { t } = useI18n();
const shell = useShell();
const connections = useConnectionsStore();
const session = useSchemaDiffStore().ensure(props.tab.id, () =>
  createSession(shell, props.tab.id, () => props.tab.payload),
);
const { state } = session;

const payload = computed(() => session.payload());
const engine = computed(() => connections.byId(payload.value.target.connectionId)?.engine ?? 'generic');
const dialect = computed(() => dialectOf(engine.value));
const canOpenInQuery = computed(() => shell.commands.exists('query.newTab'));

/** "prod-eu · shop.public": a scope as the user picked it. */
function scopeLabel(scope: ScopeChoice): string {
  const name = connections.byId(scope.connectionId)?.name ?? scope.connectionId;
  const place = [scope.database, scope.schema].filter((part) => part !== null).join('.');
  return place === '' ? name : `${name} · ${place}`;
}

const items = computed(() => state.diff?.items ?? []);
const focused = computed(() => items.value.find((i) => i.id === state.focusedId) ?? null);
const destructive = computed(() => items.value.filter((i) => i.destructive && state.checked.has(i.id)));
/** The differences by kind, as stat tiles (UI-27, board NebDiff). */
const STATS = [
  { change: 'added', tone: 'success', icon: Plus },
  { change: 'changed', tone: 'info', icon: Pencil },
  { change: 'removed', tone: 'warning', icon: Minus },
] as const;
/** Changes (board NebDiff: what applying the script changes, one row each) or Details (the tree, DDL and script). */
const view = shallowRef<'changes' | 'details'>('changes');
const TEXT = { added: 'text-success', changed: 'text-info', removed: 'text-warning' } as const;
const ICON = { added: Plus, changed: Pencil, removed: Minus } as const;
/** "orders.status" for a column or an index, by its table's name when the table is in the diff too. */
const qualified = (item: { name: string; parentId: string | null }): string => {
  const parent = item.parentId ? items.value.find((i) => i.id === item.parentId) : undefined;
  return parent ? `${parent.name}.${item.name}` : item.name;
};
function showSql(id: string): void {
  session.focus(id);
  view.value = 'details';
}
const stats = computed(() =>
  STATS.map((stat) => ({
    ...stat,
    count: state.diff?.items.filter((item) => item.change === stat.change).length ?? 0,
  })),
);

const summary = computed(() => {
  const diff = state.diff;
  if (!diff) return '';
  const count = diff.items.length;
  const time = new Date(diff.comparedAt).toLocaleTimeString();
  return t('schemaDiff.summary', {
    count,
    destructive: diff.items.filter((i) => i.destructive).length,
    time,
  });
});
const total = computed(() => state.script?.statements.length ?? 0);

const sourceName = computed(() => connections.byId(payload.value.source.connectionId)?.name ?? '');
const targetName = computed(() => connections.byId(payload.value.target.connectionId)?.name ?? '');
/** The header's line in words, and its dot: amber while anything differs. */
const status = computed(() => {
  const names = { source: sourceName.value, target: targetName.value };
  if (state.comparing) return { tone: 'neutral' as const, text: t('schemaDiff.header.comparing') };
  const diff = state.diff;
  if (!diff) return { tone: 'neutral' as const, text: t('schemaDiff.header.notYet') };
  const count = diff.items.length;
  if (count === 0) return { tone: 'success' as const, text: t('schemaDiff.header.none', names) };
  const drops = diff.items.filter((i) => i.destructive).length;
  const parts = [t('schemaDiff.header.count', { count }, count)];
  if (drops > 0) parts.push(t('schemaDiff.header.destructive', { count: drops, target: names.target }));
  return { tone: 'warning' as const, text: parts.join(' · ') };
});

const root = useTemplateRef<HTMLElement>('root');

/** Enter in the tree: this tab's definitions take the focus (another diff tab can be on screen, WP 5.14). */
async function openDefinitions(): Promise<void> {
  await nextTick();
  root.value?.querySelector<HTMLElement>('[data-testid="schemaDiff.ddl"]')?.focus();
}
</script>

<template>
  <div ref="root" class="flex h-full min-h-0 flex-col" data-testid="schemaDiff.tab">
    <CommonPageHeader
      :menu-label="t('schemaDiff.header.menu')"
      class="px-6 pt-5 pb-3"
      data-testid="schemaDiff.header"
    >
      <template #lead>
        <CommonIconTile :size="44" applet="database"><ArrowLeftRight aria-hidden="true" /></CommonIconTile>
      </template>
      <template #breadcrumb>
        <span translate="no">{{ scopeLabel(payload.target) }}</span>
      </template>
      <template #title>
        <span translate="no">{{
          t('schemaDiff.header.title', { source: sourceName, target: targetName })
        }}</span>
      </template>
      <template #status>
        <CommonStatusLine :tone="status.tone" data-testid="schemaDiff.header.status">{{
          status.text
        }}</CommonStatusLine>
      </template>
      <template #actions>
        <CommonButton
          variant="secondary"
          :title="t('schemaDiff.toolbar.swapHelp')"
          data-testid="schemaDiff.swap"
          @click="session.swap()"
        >
          {{ t('schemaDiff.header.swap') }}
        </CommonButton>
        <CommonButton :disabled="state.comparing" data-testid="schemaDiff.compare" @click="session.compare()">
          {{ state.diff ? t('schemaDiff.header.compareAgain') : t('schemaDiff.toolbar.compare') }}
          <ShortcutHint command-id="schemaDiff.compare" class="ml-1" aria-hidden="true" />
        </CommonButton>
      </template>
    </CommonPageHeader>
    <div
      role="toolbar"
      :aria-label="t('schemaDiff.toolbar.label')"
      class="border-line-faint flex flex-wrap items-end gap-2 border-b px-6 pb-3"
    >
      <ScopePicker
        side="source"
        :model-value="payload.source"
        :engine="engine"
        @update:model-value="(source) => session.update({ source })"
      />
      <ScopePicker
        side="target"
        fixed
        :model-value="payload.target"
        :engine="engine"
        @update:model-value="(target) => session.update({ target })"
      />
      <OptionsPopover :options="payload.options" @update="(options) => session.update({ options })" />
    </div>

    <CommonNotice v-if="state.banner" tone="needsYou" class="mx-6 mt-3" data-testid="schemaDiff.banner">
      {{ t(`schemaDiff.banner.${state.banner}`) }}
      <template #action>
        <CommonButton variant="outline" data-testid="schemaDiff.banner.compare" @click="session.compare()">
          {{ t('schemaDiff.banner.compare') }}
        </CommonButton>
      </template>
    </CommonNotice>
    <div v-if="state.applyError" class="m-2 grid gap-1" data-testid="schemaDiff.applyError">
      <p v-if="state.applyError.executed !== null" class="text-sm font-medium">
        {{ t('schemaDiff.applyFailed.partial', { executed: state.applyError.executed, total }) }}
      </p>
      <ErrorBlock :error="state.applyError.error" :title="t('schemaDiff.applyFailed.title')" />
    </div>
    <ErrorBlock v-if="state.error" class="m-2" :error="state.error" :title="t('schemaDiff.compareFailed')" />

    <div
      v-if="state.comparing"
      class="text-text-2 flex flex-1 items-center justify-center gap-2 text-sm"
      data-testid="schemaDiff.comparing"
    >
      <CommonSpinner class="size-4" />{{ t('schemaDiff.comparing') }}
    </div>
    <EmptyState
      v-else-if="!state.diff && !state.error"
      :title="t('schemaDiff.empty')"
      :action="{ label: t('schemaDiff.toolbar.compare'), commandId: 'schemaDiff.compare' }"
    />
    <template v-else-if="state.diff">
      <div class="grid shrink-0 grid-cols-3 gap-3 px-6 pt-3">
        <CommonStatTile
          v-for="stat in stats"
          :key="stat.change"
          :value="stat.count"
          :label="t(`schemaDiff.stat.${stat.change}`)"
          :tone="stat.tone"
          :data-testid="`schemaDiff.stat.${stat.change}`"
        >
          <template #icon><component :is="stat.icon" aria-hidden="true" /></template>
        </CommonStatTile>
      </div>
      <div
        class="text-text-3 border-line-faint flex flex-wrap items-center gap-x-3 border-b px-6 py-1.5 text-xs"
      >
        <span data-testid="schemaDiff.summary">{{ summary }}</span>
        <span v-for="warning in state.diff.warnings ?? []" :key="warning" data-testid="schemaDiff.warning">{{
          warning
        }}</span>
      </div>
      <CommonTabs
        :model-value="view"
        class="flex min-h-0 flex-1 flex-col"
        @update:model-value="(value) => (view = value as 'changes' | 'details')"
      >
        <CommonTabsList variant="segmented" class="mx-6 my-3" :aria-label="t('schemaDiff.view.label')">
          <CommonTabsTrigger value="changes" data-testid="schemaDiff.view.changes">{{
            t('schemaDiff.view.changes')
          }}</CommonTabsTrigger>
          <CommonTabsTrigger value="details" data-testid="schemaDiff.view.details">{{
            t('schemaDiff.view.details')
          }}</CommonTabsTrigger>
        </CommonTabsList>
        <CommonTabsContent
          value="changes"
          force-mount
          class="min-h-0 flex-1 overflow-auto px-6 pb-6 data-[state=inactive]:hidden"
        >
          <CommonListCard
            :title="t('schemaDiff.changes.title', { target: targetName })"
            :count="items.length"
            data-testid="schemaDiff.changes"
          >
            <ul class="m-0 list-none p-0">
              <li v-for="item in items" :key="item.id">
                <CommonListRow :data-testid="`schemaDiff.changes.row.${item.id}`">
                  <template #lead>
                    <component
                      :is="ICON[item.change]"
                      class="size-4 shrink-0"
                      :class="TEXT[item.change]"
                      aria-hidden="true"
                    />
                  </template>
                  <template #title
                    ><span class="font-mono" translate="no">{{ qualified(item) }}</span></template
                  >
                  <template #meta>
                    <span class="flex flex-wrap gap-1">
                      <CommonChip>{{ t(`schemaDiff.kindWord.${item.kind}`) }}</CommonChip>
                      <CommonChip>{{ t(`schemaDiff.changes.${item.change}`) }}</CommonChip>
                    </span>
                  </template>
                  <template #trailing>
                    <CommonBadge v-if="item.destructive" tone="danger">{{
                      t('schemaDiff.destructive')
                    }}</CommonBadge>
                    <CommonButton
                      variant="ghost"
                      size="sm"
                      :data-testid="`schemaDiff.changes.sql.${item.id}`"
                      @click="showSql(item.id)"
                      ><Code aria-hidden="true" />{{ t('schemaDiff.changes.sql') }}</CommonButton
                    >
                  </template>
                </CommonListRow>
              </li>
            </ul>
          </CommonListCard>
        </CommonTabsContent>
        <CommonTabsContent
          value="details"
          force-mount
          class="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
        >
          <CommonResizablePanelGroup direction="horizontal" class="min-h-0 flex-1">
            <CommonResizablePanel :default-size="35" :min-size="20">
              <DiffTree
                :items="items"
                :checked="state.checked"
                :focused-id="state.focusedId"
                :filter="state.filter"
                @toggle="session.setChecked(toggled($event, state.checked))"
                @check="session.setChecked($event)"
                @focus="session.focus($event)"
                @update:filter="state.filter = $event"
                @open="openDefinitions"
              />
            </CommonResizablePanel>
            <CommonResizableHandle />
            <CommonResizablePanel :default-size="65">
              <CommonResizablePanelGroup direction="vertical">
                <CommonResizablePanel :default-size="50" :min-size="15">
                  <DdlDiff
                    :item="focused"
                    :source-label="scopeLabel(payload.source)"
                    :target-label="scopeLabel(payload.target)"
                    :dialect="dialect"
                  />
                </CommonResizablePanel>
                <CommonResizableHandle />
                <CommonResizablePanel :default-size="50" :min-size="15">
                  <ScriptPane
                    :script="state.script"
                    :format="state.format"
                    :scripting="state.scripting"
                    :dialect="dialect"
                    :can-open-in-query="canOpenInQuery"
                    :target-label="scopeLabel(payload.target)"
                    @format="session.setFormat($event)"
                    @copy="session.copy()"
                    @save="session.save()"
                    @open-in-query="session.openInQuery()"
                    @apply="session.review()"
                  />
                </CommonResizablePanel>
              </CommonResizablePanelGroup>
            </CommonResizablePanel>
          </CommonResizablePanelGroup>
        </CommonTabsContent>
      </CommonTabs>
    </template>

    <ReviewDialog
      v-if="state.reviewScript"
      :open="state.reviewing"
      :script="state.reviewScript"
      :destructive="destructive"
      :target="scopeLabel(payload.target)"
      :dialect="dialect"
      :applying="state.applying"
      @close="session.closeReview()"
      @apply="session.apply()"
    />
  </div>
</template>
