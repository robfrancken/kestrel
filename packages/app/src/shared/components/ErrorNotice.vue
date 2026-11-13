<script setup lang="ts">
import type { SuiteError } from '@suite/contracts';
import { CommonMoreFold, CommonNotice } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from './ErrorBlock.vue';

// One problem on a page (UI-14, board "Errors"; UI design pass principle 5): one red notice that says in words what
// failed and why, with its one action (the `action` slot: Try again, Edit connection…). "Show the details" folds the
// rest for a bug report: the database's own words, the hint, the code and Copy (ErrorBlock). `title` says what failed
// ("Couldn't load the sites."); the error's message says why.
const props = defineProps<{ error: SuiteError; title?: string }>();
const { t } = useI18n();
const sentence = computed(() => [props.title, props.error.message].filter(Boolean).join(' '));
</script>

<template>
  <div class="flex flex-col gap-2" data-testid="shared.errorNotice">
    <CommonNotice tone="failed">
      {{ sentence }}
      <template v-if="$slots.action" #action><slot name="action" /></template>
    </CommonNotice>
    <CommonMoreFold :label="t('shell.errorNotice.details')" data-testid="shared.errorNotice.details">
      <ErrorBlock :error="error" />
    </CommonMoreFold>
  </div>
</template>
