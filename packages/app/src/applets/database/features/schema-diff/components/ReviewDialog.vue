<script setup lang="ts">
import type { DiffItem } from '@suite/contracts';
import type { SqlDialect } from '@suite/sql-tools';
import {
  CommonAlert,
  CommonAlertDescription,
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { ScriptResult } from '../composables/session';
import ScriptText from './ScriptText.vue';

// The review before Apply (WP 5.12 §2.7, SAFE-5): exactly the statements that will run, the warnings, the destructive
// differences by name, and, where the engine commits each statement, that a failure leaves the target partly changed.
// Apply then goes through the safety gate, whose dialog asks again where the rung says so.
const props = defineProps<{
  open: boolean;
  script: ScriptResult;
  destructive: DiffItem[];
  target: string;
  dialect: SqlDialect;
  applying: boolean;
}>();
const emit = defineEmits<{ close: []; apply: [] }>();
const { t } = useI18n();
// UI clarity: why Cancel and Run are disabled, or null when they aren't.
const applyBlocked = computed(() => (props.applying ? t('schemaDiff.review.applying') : null));
</script>

<template>
  <CommonDialog :open="open" @update:open="(value: boolean) => !value && emit('close')">
    <CommonDialogContent
      class="flex max-h-[85vh] flex-col gap-3 sm:max-w-3xl"
      data-testid="schemaDiff.review"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('schemaDiff.review.title') }}</CommonDialogTitle>
        <CommonDialogDescription class="text-text-2">{{
          t('schemaDiff.review.description', { target })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <CommonAlert
        v-if="!script.transactional"
        variant="destructive"
        data-testid="schemaDiff.review.nonTransactional"
      >
        <CommonAlertDescription>{{
          t('schemaDiff.review.nonTransactional', { target })
        }}</CommonAlertDescription>
      </CommonAlert>
      <div v-if="destructive.length > 0" data-testid="schemaDiff.review.destructive">
        <p class="text-sm font-medium">{{ t('schemaDiff.review.destructive') }}</p>
        <ul class="text-danger list-disc pl-5 text-sm">
          <li v-for="item in destructive" :key="item.id">{{ item.name }}</li>
        </ul>
      </div>
      <ul v-if="script.warnings.length > 0" class="text-text-2 list-disc pl-5 text-sm">
        <li v-for="warning in script.warnings" :key="warning">{{ warning }}</li>
      </ul>
      <p class="text-sm font-medium">{{ t('schemaDiff.review.statements') }}</p>
      <ScriptText
        class="min-h-40 flex-1"
        :sql="script.text"
        :dialect="dialect"
        :label="t('schemaDiff.review.statements')"
        test-id="schemaDiff.review.statements"
      />
      <CommonDialogFooter>
        <p
          v-if="applyBlocked"
          class="text-text-2 self-center text-xs sm:mr-auto"
          data-testid="schemaDiff.review.disabledReason"
        >
          {{ applyBlocked }}
        </p>
        <CommonButton
          variant="outline"
          :disabled="applyBlocked !== null"
          data-testid="schemaDiff.review.cancel"
          @click="emit('close')"
        >
          {{ t('schemaDiff.review.cancel') }}
        </CommonButton>
        <CommonButton
          :disabled="applyBlocked !== null"
          data-testid="schemaDiff.review.confirm"
          @click="emit('apply')"
        >
          {{ t('schemaDiff.review.confirm', { target }) }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
