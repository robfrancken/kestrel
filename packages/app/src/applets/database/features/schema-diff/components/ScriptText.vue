<script setup lang="ts">
import type { SqlDialect } from '@suite/sql-tools';

import SqlPreview from '#app/shared/components/SqlPreview.vue';

// A script, read-only, in a box the keyboard can reach and scroll: the box scrolls, not the editor inside it, whose
// own scroller can't take the focus while it is read-only (axe scrollable-region-focusable).
defineProps<{ sql: string; dialect: SqlDialect; label: string; testId: string }>();
</script>

<template>
  <div
    role="region"
    tabindex="0"
    :aria-label="label"
    class="focus-visible:ring-accent-ring min-h-0 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset"
    :data-testid="`${testId}.scroll`"
  >
    <SqlPreview class="min-h-full" :sql="sql" :dialect="dialect" :label="label" :test-id="testId" />
  </div>
</template>
