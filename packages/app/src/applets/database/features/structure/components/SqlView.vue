<script setup lang="ts">
import { SqlEditor } from '@suite/sql-editor';

import { dialectOf, useEditorSettings } from '../composables/editor-settings';
import { useFeature } from '../composables/context';

// A read-only SqlEditor: the DDL section and every preview.
defineProps<{ sql: string }>();
const feature = useFeature();
const settings = useEditorSettings(feature.core);
const dialect = dialectOf(feature.context.get('connection.engine'));
</script>

<template>
  <div class="min-h-0 overflow-auto rounded-md border">
    <SqlEditor :model-value="sql" :dialect="dialect" :settings="settings" read-only />
  </div>
</template>
