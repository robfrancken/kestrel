<script setup lang="ts">
import SqlView from '../SqlView.vue';

// DDL (WP 2.4 item 1): schema.ddl in a read-only SqlEditor.
defineProps<{ sql: string }>();
</script>

<template>
  <SqlView :sql="sql" data-testid="structure.ddl" />
</template>
