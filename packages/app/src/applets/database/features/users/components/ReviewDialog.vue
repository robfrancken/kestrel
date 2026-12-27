<script setup lang="ts">
import { PASSWORD_MASK, toSuiteError, type SecurityOperation, type SuiteError } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import SqlPreview from '#app/shared/components/SqlPreview.vue';
import { visibleControls } from '#app/shared/controls';
import { dialectOf } from '#app/shared/dialect';
import { useShell } from '#app/shell/use-shell';
import { applyChanges, refusalOf } from '../composables/apply';
import { appliedChangeIds, operationsOf, unstage } from '../composables/changes';
import type { UsersTab } from '../composables/tab';

// Review changes (WP 5.11 plan §2.9): users.preview of every staged change, the exact statements with passwords as
// PASSWORD_MASK and server names through visibleControls, the warnings, and whether it runs in one transaction. Apply
// runs them through the gate (the safety dialog asks, with the typed name where it must); a success clears the tray
// and the secret box, a failure keeps the dialog open with what stayed applied and takes those changes off the tray.

const props = defineProps<{ open: boolean; tab: UsersTab }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
const shell = useShell();

interface Preview {
  operations: SecurityOperation[];
  sources: string[][];
  statements: { display: string; operation: number }[];
  warnings: string[];
  transactional: boolean;
}

const preview = shallowRef<Preview | null>(null);
const previewError = shallowRef<SuiteError | null>(null);
const failure = shallowRef<{ error: SuiteError; executed: number | null; total: number } | null>(null);
const busy = shallowRef(false);
const loading = shallowRef(false);
const readOnly = computed(() => shell.context.get('safety.level') === 'readOnly');
const dialect = computed(() => dialectOf(shell.context.get('connection.engine')));
// UI clarity: why Apply (and Copy SQL, Cancel) are disabled, or null when Apply isn't.
const applyBlocked = computed(() => {
  if (readOnly.value) return t('users.blocked.readOnly');
  if (previewError.value) return t('users.blocked.previewFailed');
  if (loading.value) return t('users.blocked.loading');
  if (!preview.value || preview.value.statements.length === 0) return t('users.blocked.noStatements');
  if (busy.value) return t('users.blocked.applying');
  return null;
});

async function load(): Promise<void> {
  preview.value = null;
  previewError.value = null;
  failure.value = null;
  loading.value = true;
  try {
    const { operations, sources } = operationsOf(props.tab.changes.value, props.tab.box);
    if (operations.length === 0) return;
    const answer = await shell.core.users.preview({ connectionId: props.tab.connectionId, operations });
    preview.value = { operations, sources, ...answer };
  } catch (cause) {
    previewError.value = toSuiteError(cause);
  } finally {
    loading.value = false;
  }
}
watch(
  () => props.open,
  (open) => {
    if (open) void load();
    else preview.value = null;
  },
  { immediate: true },
);

const sql = computed(() =>
  (preview.value?.statements ?? []).map((statement) => `${visibleControls(statement.display)};`).join('\n'),
);
const masked = computed(() =>
  (preview.value?.statements ?? []).some((s) => s.display.includes(PASSWORD_MASK)),
);

async function copy(): Promise<void> {
  const header = masked.value ? `${t('users.review.maskedComment', { mask: PASSWORD_MASK })}\n` : '';
  await shell.platform.clipboard.writeText(header + sql.value);
  shell.toasts.show({ kind: 'success', title: t('users.review.copied') });
}

function refusal(error: SuiteError): string | null {
  const found = refusalOf(error);
  return found ? t(found.key, found.params) : null;
}

async function apply(): Promise<void> {
  const current = preview.value;
  if (!current || busy.value) return;
  busy.value = true;
  try {
    const outcome = await applyChanges(shell, {
      connectionId: props.tab.connectionId,
      operations: current.operations,
      statements: current.statements.length,
    });
    if (outcome.status === 'cancelled') return;
    if (outcome.status === 'applied') {
      shell.toasts.show({ kind: 'success', title: t('users.review.applied', { count: outcome.executed }) });
      props.tab.discard();
      emit('close');
    } else {
      failure.value = { error: outcome.error, executed: outcome.executed, total: current.statements.length };
      if (outcome.executed !== null && outcome.executed > 0) {
        const done = appliedChangeIds(
          current.sources,
          current.statements.map((statement) => statement.operation),
          outcome.executed,
        );
        let next = props.tab.changes.value;
        for (const id of done) next = unstage(next, id, props.tab.box);
        props.tab.setChanges(next);
      }
    }
    await props.tab.refresh();
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <CommonDialog :open="open" @update:open="(open: boolean) => !open && !busy && emit('close')">
    <CommonDialogContent
      class="flex max-h-[85vh] flex-col gap-3 sm:max-w-3xl"
      data-testid="users.review.dialog"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('users.review.title') }}</CommonDialogTitle>
        <CommonDialogDescription class="text-text-2">{{
          preview?.transactional ? t('users.review.transactional') : t('users.review.oneByOne')
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div v-if="previewError" class="grid gap-2">
        <p v-if="refusal(previewError)" class="text-sm" role="alert" data-testid="users.review.refusal">
          {{ refusal(previewError) }}
        </p>
        <ErrorBlock :error="previewError" :title="t('users.review.previewFailed')" />
      </div>
      <template v-else-if="preview">
        <div class="min-h-40 flex-1 overflow-auto">
          <SqlPreview
            :sql="sql"
            :dialect="dialect"
            :label="t('users.review.statements')"
            test-id="users.review.statements"
          />
        </div>
        <ul v-if="preview.warnings.length > 0" class="grid gap-1 text-sm" data-testid="users.review.warnings">
          <li
            v-for="warning in preview.warnings"
            :key="warning"
            class="text-warning"
            dir="ltr"
            style="unicode-bidi: isolate"
          >
            {{ visibleControls(warning) }}
          </li>
        </ul>
        <div v-if="failure" class="grid gap-2" data-testid="users.review.failure">
          <p v-if="refusal(failure.error)" class="text-sm" role="alert">{{ refusal(failure.error) }}</p>
          <ErrorBlock :error="failure.error" :title="t('users.review.failed')" />
          <p v-if="failure.executed !== null && !preview.transactional" class="text-text-2 text-sm">
            {{ t('users.review.stayed', { executed: failure.executed, total: failure.total }) }}
          </p>
        </div>
      </template>
      <CommonDialogFooter>
        <p
          v-if="applyBlocked"
          class="text-muted-foreground self-center text-xs sm:mr-auto"
          data-testid="users.review.disabledReason"
        >
          {{ applyBlocked }}
        </p>
        <CommonButton variant="outline" :disabled="!preview" data-testid="users.review.copy" @click="copy">{{
          t('users.review.copy')
        }}</CommonButton>
        <CommonButton
          variant="secondary"
          :disabled="busy"
          data-testid="users.review.cancel"
          @click="emit('close')"
          >{{ t('users.cancel') }}</CommonButton
        >
        <CommonButton :disabled-reason="applyBlocked" data-testid="users.review.apply" @click="apply">{{
          t('users.review.apply', { count: preview?.statements.length ?? 0 })
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
