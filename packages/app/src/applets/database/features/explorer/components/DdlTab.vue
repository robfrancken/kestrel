<script setup lang="ts">
import type { SuiteError, ObjectRef } from '@suite/contracts';
import { SqlEditor, type EditorSettings } from '@suite/sql-editor';
import { CommonButton, CommonSpinner } from '@suite/ui-kit';
import { Copy, RefreshCw, SquareTerminal } from '@lucide/vue';
import { computed, onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { dialectOf } from '#app/shared/dialect';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useCore, useShell } from '#app/shell/use-shell';

// The DDL viewer (tab type 'ddl', WP 2.1 item 6, spec NAV-4): schema.ddl in a read-only SqlEditor, with Copy,
// "Open in new query tab" (query.newTab, hidden until that command exists) and Refresh.
const props = defineProps<{ tab: { id: string; payload: { ref: ObjectRef } } }>();
const core = useCore();
const shell = useShell();
const settings = useSettingsStore();
const connections = useConnectionsStore();
const { t } = useI18n();

const sql = shallowRef('');
const loading = shallowRef(true);
const error = shallowRef<SuiteError | null>(null);
const ref = computed(() => props.tab.payload.ref);
const dialect = computed(() => dialectOf(connections.byId(ref.value.connectionId)?.engine));
const canOpenInQuery = computed(() => shell.commands.exists('query.newTab'));
// UI clarity: why Copy and Open are disabled, or null when they aren't.
const loadingBlocked = computed(() => (loading.value ? t('explorer.ddl.wait') : null));
const editorSettings = computed<EditorSettings>(() => ({
  fontFamily: settings.get('editor.fontFamily'),
  fontSize: settings.get('editor.fontSize'),
  tabSize: settings.get('editor.tabSize'),
  lineNumbers: settings.get('editor.lineNumbers'),
  wordWrap: settings.get('editor.wordWrap'),
  autocomplete: false,
}));

async function load(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    // The tab payload is reactive: send a plain copy.
    sql.value = (await core.schema.ddl({ ref: { ...ref.value } })).sql;
  } catch (caught) {
    error.value = caught as SuiteError;
  } finally {
    loading.value = false;
  }
}

async function copy(): Promise<void> {
  await shell.platform.clipboard.writeText(sql.value);
  shell.toasts.show({ kind: 'success', title: t('explorer.ddl.copied') });
}

function openInQuery(): void {
  void shell.commands.execute('query.newTab', { sql: sql.value, connectionId: ref.value.connectionId });
}

onMounted(load);
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="explorer.ddl">
    <div class="flex items-center gap-1 border-b px-2 py-1">
      <span class="truncate text-sm font-medium" data-testid="explorer.ddl.title">
        {{ t('explorer.ddl.title', { name: ref.name, kind: t(`explorer.kindOne.${ref.kind}`) }) }}
      </span>
      <div class="ml-auto flex items-center gap-1">
        <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
        <span
          class="inline-flex"
          :title="loadingBlocked ?? undefined"
          :tabindex="loadingBlocked ? 0 : undefined"
          data-testid="explorer.ddl.copy.reason"
        >
          <CommonButton
            variant="ghost"
            size="sm"
            :disabled="loadingBlocked !== null"
            data-testid="explorer.ddl.copy"
            @click="copy"
          >
            <Copy class="size-3.5" />{{ t('explorer.ddl.copy') }}
          </CommonButton>
        </span>
        <span
          v-if="canOpenInQuery"
          class="inline-flex"
          :title="loadingBlocked ?? undefined"
          :tabindex="loadingBlocked ? 0 : undefined"
          data-testid="explorer.ddl.openInQuery.reason"
        >
          <CommonButton
            variant="ghost"
            size="sm"
            :disabled="loadingBlocked !== null"
            data-testid="explorer.ddl.openInQuery"
            @click="openInQuery"
          >
            <SquareTerminal class="size-3.5" />{{ t('explorer.ddl.openInQuery') }}
          </CommonButton>
        </span>
        <CommonButton variant="ghost" size="sm" data-testid="explorer.ddl.refresh" @click="load">
          <RefreshCw class="size-3.5" />{{ t('explorer.ddl.refresh') }}
        </CommonButton>
      </div>
    </div>
    <ErrorBlock v-if="error" class="m-3" :error="error" />
    <div
      v-else-if="loading && sql === ''"
      class="flex flex-1 items-center justify-center"
      data-testid="explorer.ddl.loading"
    >
      <CommonSpinner />
    </div>
    <div v-else class="min-h-0 flex-1" data-testid="explorer.ddl.editor">
      <SqlEditor :model-value="sql" :dialect="dialect" :settings="editorSettings" read-only class="h-full" />
    </div>
  </div>
</template>
