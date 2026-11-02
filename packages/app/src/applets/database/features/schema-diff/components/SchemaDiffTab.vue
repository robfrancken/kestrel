<script setup lang="ts">
import {
  CommonAlert,
  CommonAlertDescription,
  CommonButton,
  CommonResizableHandle,
  CommonResizablePanel,
  CommonResizablePanelGroup,
  CommonSpinner,
} from '@suite/ui-kit';
import { ArrowLeftRight, GitCompareArrows } from '@lucide/vue';
import { computed, nextTick, useTemplateRef } from 'vue';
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

// The Schema diff tab (WP 5.12 §2.7): the two pickers, swap, options and Compare in the toolbar; then the difference
// tree, the focused difference's definitions and the script for the checked ones, with Apply behind a review.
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

const root = useTemplateRef<HTMLElement>('root');

/** Enter in the tree: this tab's definitions take the focus (another diff tab can be on screen, WP 5.14). */
async function openDefinitions(): Promise<void> {
  await nextTick();
  root.value?.querySelector<HTMLElement>('[data-testid="schemaDiff.ddl"]')?.focus();
}
</script>

<template>
  <div ref="root" class="flex h-full min-h-0 flex-col" data-testid="schemaDiff.tab">
    <div
      role="toolbar"
      :aria-label="t('schemaDiff.toolbar.label')"
      class="flex flex-wrap items-end gap-2 border-b px-3 py-2"
    >
      <ScopePicker
        side="source"
        :model-value="payload.source"
        :engine="engine"
        @update:model-value="(source) => session.update({ source })"
      />
      <CommonButton
        variant="outline"
        size="icon-sm"
        :aria-label="t('schemaDiff.toolbar.swap')"
        :title="`${t('schemaDiff.toolbar.swap')}. ${t('schemaDiff.toolbar.swapHelp')}`"
        data-testid="schemaDiff.swap"
        @click="session.swap()"
      >
        <ArrowLeftRight class="size-3.5" />
      </CommonButton>
      <ScopePicker
        side="target"
        fixed
        :model-value="payload.target"
        :engine="engine"
        @update:model-value="(target) => session.update({ target })"
      />
      <OptionsPopover :options="payload.options" @update="(options) => session.update({ options })" />
      <div class="ml-auto flex items-center gap-2">
        <CommonButton
          size="sm"
          :disabled="state.comparing"
          data-testid="schemaDiff.compare"
          @click="session.compare()"
        >
          <GitCompareArrows class="size-3.5" />{{ t('schemaDiff.toolbar.compare') }}
        </CommonButton>
        <ShortcutHint command-id="schemaDiff.compare" />
      </div>
    </div>

    <CommonAlert v-if="state.banner" class="m-2 flex items-center gap-2" data-testid="schemaDiff.banner">
      <CommonAlertDescription class="flex-1">{{
        t(`schemaDiff.banner.${state.banner}`)
      }}</CommonAlertDescription>
      <CommonButton
        size="sm"
        variant="outline"
        data-testid="schemaDiff.banner.compare"
        @click="session.compare()"
      >
        {{ t('schemaDiff.banner.compare') }}
      </CommonButton>
    </CommonAlert>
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
      <div class="text-text-2 flex flex-wrap items-center gap-x-3 border-b px-3 py-1 text-xs">
        <span data-testid="schemaDiff.summary">{{ summary }}</span>
        <span v-for="warning in state.diff.warnings ?? []" :key="warning" data-testid="schemaDiff.warning">{{
          warning
        }}</span>
      </div>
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
