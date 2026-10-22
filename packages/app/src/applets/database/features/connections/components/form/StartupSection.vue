<script setup lang="ts">
import { SqlEditor, type EditorSettings } from '@suite/sql-editor';
import {
  CommonButton,
  CommonCollapsible,
  CommonCollapsibleContent,
  CommonCollapsibleTrigger,
} from '@suite/ui-kit';
import { ChevronDown, ChevronRight } from '@lucide/vue';
import { refDebounced } from '@vueuse/core';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { dialectOf } from '#app/shared/dialect';
import { STATUS_ICONS } from '#app/shared/icons';
import { useSettingsStore } from '#app/shell/stores/settings';
import {
  startupMessages,
  startupSummary,
  statementCount,
} from '#app/applets/database/features/connections/composables/startup';
import { useConnectionDraftStore } from '#app/applets/database/features/connections/stores/draft';
import PreConnectFields from './PreConnectFields.vue';

// The form's Startup section (database 1.x §7.1), for every engine: startup SQL (CONN-11) and the pre-connect command
// (CONN-12). Collapsed, with a one-line summary of what is set. The SQL is checked as it is typed by the rule the core
// applies when saving (§7.3).
defineProps<{ errors: Record<string, string> }>();
const store = useConnectionDraftStore();
const settings = useSettingsStore();
const { t } = useI18n();

const open = shallowRef(false);
const sql = computed(() => store.draft?.startupSql ?? '');
const dialect = computed(() => dialectOf(store.draft?.engine));
const summary = computed(() =>
  store.draft
    ? startupSummary(store.draft)
        .map((part) => t(part.key, part.values ?? {}))
        .join(t('connections.startup.separator'))
    : '',
);
// Problems wait for typing to pause, so a half-typed word isn't flagged; Save is blocked at once (validation.ts).
const checked = refDebounced(sql, 300);
const problems = computed(() =>
  startupMessages(checked.value, dialect.value).map((message) => t(message.key, message.values ?? {})),
);
const statements = computed(() => statementCount(checked.value, dialect.value));
const editorSettings = computed<EditorSettings>(() => ({
  fontFamily: settings.get('editor.fontFamily'),
  fontSize: settings.get('editor.fontSize'),
  tabSize: settings.get('editor.tabSize'),
  lineNumbers: false,
  wordWrap: true,
  autocomplete: false,
}));

function setSql(text: string): void {
  if (store.draft) store.draft.startupSql = text;
}
</script>

<template>
  <CommonCollapsible v-if="store.draft" v-model:open="open" class="grid gap-3">
    <div class="flex items-center gap-2">
      <CommonCollapsibleTrigger as-child>
        <CommonButton
          type="button"
          variant="ghost"
          class="-ml-2"
          data-testid="connections.form.startup.toggle"
        >
          <ChevronDown v-if="open" class="size-3.5" />
          <ChevronRight v-else class="size-3.5" />
          {{ t('connections.startup.title') }}
        </CommonButton>
      </CommonCollapsibleTrigger>
      <span
        v-if="summary"
        class="text-muted-foreground ml-auto truncate text-xs"
        data-testid="connections.form.startup.summary"
        >{{ summary }}</span
      >
    </div>
    <CommonCollapsibleContent class="grid gap-4">
      <div class="grid gap-1">
        <span class="text-sm font-medium">{{ t('connections.startup.sql') }}</span>
        <div class="h-28 overflow-hidden rounded-md border" data-testid="connections.form.startup.sql">
          <SqlEditor
            :model-value="sql"
            :dialect="dialect"
            :settings="editorSettings"
            :label="t('connections.startup.sql')"
            class="h-full"
            @update:model-value="setSql"
          />
        </div>
        <ul v-if="problems.length > 0" class="text-destructive grid gap-0.5 text-xs" role="alert">
          <li
            v-for="(problem, index) in problems"
            :key="index"
            :data-testid="`connections.form.startup.problem.${index}`"
          >
            {{ problem }}
          </li>
        </ul>
        <p
          v-else-if="statements > 0"
          class="text-muted-foreground flex items-center gap-1 text-xs"
          data-testid="connections.form.startup.allowed"
        >
          <component :is="STATUS_ICONS.ok" class="text-success size-3.5" />
          {{
            statements === 1
              ? t('connections.startup.allowedOne')
              : t('connections.startup.allowed', { count: statements })
          }}
        </p>
        <p class="text-muted-foreground text-xs" data-testid="connections.form.startup.help">
          {{ t('connections.startup.help') }}
        </p>
      </div>
      <PreConnectFields :errors="errors" />
    </CommonCollapsibleContent>
  </CommonCollapsible>
</template>
