<script setup lang="ts">
import SqlPreview from '#app/shared/components/SqlPreview.vue';
import { dialectOf } from '#app/shared/dialect';
import { useEditorSettings } from '../composables/editor-settings';
import { useFeature } from '../composables/context';

// A read-only SqlEditor: the DDL section and every preview.
defineProps<{ sql: string }>();
const feature = useFeature();
const settings = useEditorSettings(feature.core);
const dialect = dialectOf(feature.context.get('connection.engine'));
</script>

<template>
  <SqlPreview :sql="sql" :dialect="dialect" :settings="settings" />
</template>
