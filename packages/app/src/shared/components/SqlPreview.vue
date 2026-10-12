<script setup lang="ts">
import { SqlEditor, type EditorSettings } from '@suite/sql-editor';
import type { SqlDialect } from '@suite/sql-tools';

// Read-only SQL in a bordered box (WP 3.6, UI-A): the filter SQL, the structure previews and the review dialog. The
// box may shrink below the SQL's width (min-w-0) and scrolls inside, so a long line never pushes it past its dialog.
withDefaults(
  defineProps<{
    sql: string;
    dialect: SqlDialect;
    settings?: EditorSettings;
    testId?: string;
    /** The editor's accessible name, localized by the caller. */
    label?: string;
  }>(),
  {
    settings: () => ({
      fontFamily: '',
      fontSize: 13,
      tabSize: 2,
      lineNumbers: false,
      wordWrap: true,
      autocomplete: false,
    }),
    testId: undefined,
    label: undefined,
  },
);
</script>

<template>
  <div class="min-h-0 min-w-0 overflow-auto rounded-md border" :data-testid="testId">
    <SqlEditor :model-value="sql" :dialect="dialect" :settings="settings" :label="label" read-only />
  </div>
</template>
