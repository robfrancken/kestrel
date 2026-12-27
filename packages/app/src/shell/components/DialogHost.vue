<script setup lang="ts">
import { Check, Trash2 } from '@lucide/vue';
import {
  CommonAlertDialog,
  CommonAlertDialogAction,
  CommonAlertDialogCancel,
  CommonAlertDialogContent,
  CommonAlertDialogDescription,
  CommonAlertDialogFooter,
  CommonAlertDialogHeader,
  CommonAlertDialogTitle,
  CommonButton,
  CommonIconTile,
  CommonInput,
  CommonLabel,
  CommonTypeToConfirm,
  commonButtonVariants,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import type { DialogRequest } from '#app/services/dialogs';
import ExecutionConfirmHead from '#app/shared/components/ExecutionConfirmHead.vue';
import { executionDanger } from '#app/shared/execution-danger';
import { useShellInternal } from '../use-shell';

// Shows the DialogService's requests one at a time (spec 02 §9.3), including the default execution confirmation. A
// confirm (UI design pass v2, board PatDialogs) has its question, Cancel and a button that names the action; a
// destructive one also has a red bin tile, the one tile that says something here, and a red button. The execution
// confirm (board PatDialogs, Production, as the database's own ConfirmDialog draws it) has a shield tile, red on
// production or for a destructive statement, the environment, the statement count and "Destructive" as badges, and
// the name typed into CommonTypeToConfirm; Run stays pale until it matches. A prompt opens with its text field focused and
// its text selected, so typing starts at once (hunt 5, F7: the alert dialog focused Cancel). A prompt with a `pick` has
// a button beside its field (Quick connect's Browse…, hunt 5 design call 14).
const shell = useShellInternal();
const { t } = useI18n();
const current = computed<DialogRequest | null>(() => shell.dialogs.queue.value[0] ?? null);
const text = shallowRef('');
const PROMPT_INPUT = 'shell-dialog-input';

watch(current, (request) => {
  text.value = request?.kind === 'prompt' ? request.initial : '';
  shell.context.set('focus', request ? 'dialog' : 'other');
});

/** The execution confirm's danger: the shared rule (production, or a statement that destroys data). */
const execution = computed(() => {
  const request = current.value;
  return request?.kind === 'execution' ? executionDanger(request.request) : null;
});

const typedNameOk = computed(() => {
  const request = current.value;
  return (
    request?.kind !== 'execution' ||
    !request.request.requireTypedName ||
    text.value === request.request.connectionName
  );
});

/** The alert dialog focuses its Cancel in a nextTick of its own, after this handler: a prompt's field follows that. */
function focusPrompt(event: Event): void {
  if (current.value?.kind !== 'prompt') return;
  event.preventDefault();
  setTimeout(() => {
    const input = document.getElementById(PROMPT_INPUT);
    if (!(input instanceof HTMLInputElement)) return;
    input.focus();
    input.select();
  }, 0);
}

/** The prompt's `pick`: a value answers the prompt with it; none (cancelled) leaves it open. */
async function pick(): Promise<void> {
  const request = current.value;
  if (request?.kind !== 'prompt' || !request.pick) return;
  const value = await request.pick.run();
  if (value === null || current.value !== request) return;
  text.value = value;
  answer(true);
}

function answer(ok: boolean): void {
  const request = current.value;
  if (!request) return;
  const accepted = ok && typedNameOk.value;
  const value = text.value;
  shell.dialogs.done(request.id);
  if (request.kind === 'confirm' || request.kind === 'execution') request.resolve(accepted);
  else if (request.kind === 'prompt') request.resolve(ok ? value : null);
  else request.resolve();
}

// The footer buttons close the dialog themselves before their click handler runs, so a close (Escape, or a
// button) answers "no" only after that handler had its turn, and only if the same request is still showing.
function dismissed(): void {
  const id = current.value?.id;
  queueMicrotask(() => {
    if (id !== undefined && current.value?.id === id) answer(false);
  });
}
</script>

<template>
  <CommonAlertDialog :open="current !== null" @update:open="(open: boolean) => !open && dismissed()">
    <CommonAlertDialogContent v-if="current" data-testid="shell.dialog" @open-auto-focus="focusPrompt">
      <template v-if="current.kind === 'execution'">
        <CommonAlertDialogHeader class="text-left">
          <ExecutionConfirmHead
            :environment="current.request.environment"
            :statements="current.request.statements"
            test-id-prefix="shell.dialog"
          >
            <CommonAlertDialogTitle>{{
              t(
                'shell.dialog.execution.title',
                { count: current.request.statements.length },
                current.request.statements.length,
              )
            }}</CommonAlertDialogTitle>
          </ExecutionConfirmHead>
          <CommonAlertDialogDescription>
            {{
              t('shell.dialog.execution.message', {
                connection: current.request.connectionName,
                environment: t(`shell.environment.${current.request.environment}`),
              })
            }}
          </CommonAlertDialogDescription>
        </CommonAlertDialogHeader>
        <pre
          class="bg-muted max-h-60 overflow-auto rounded p-2 font-mono text-xs"
          data-testid="shell.dialog.statements"
          >{{ current.request.statements.map((s) => s.sql).join(';\n') }}</pre>
        <CommonTypeToConfirm
          v-if="current.request.requireTypedName"
          id="shell-dialog-typed"
          v-model="text"
          :expected="current.request.connectionName"
          :label="t('shell.dialog.execution.typeName', { name: current.request.connectionName })"
          :placeholder="current.request.connectionName"
          data-testid="shell.dialog.typedName"
        />
      </template>
      <CommonAlertDialogHeader v-else class="text-left">
        <CommonIconTile
          v-if="current.kind === 'confirm' && current.destructive"
          :size="40"
          tone="danger"
          class="mb-1 self-start"
          data-testid="shell.dialog.tile"
        >
          <Trash2 aria-hidden="true" />
        </CommonIconTile>
        <CommonAlertDialogTitle>{{ current.title }}</CommonAlertDialogTitle>
        <CommonAlertDialogDescription v-if="current.kind !== 'prompt'">{{
          current.message
        }}</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <div v-if="current.kind === 'prompt'" class="grid gap-1.5">
        <CommonLabel :for="PROMPT_INPUT">{{ current.label }}</CommonLabel>
        <div class="flex gap-1.5">
          <CommonInput
            :id="PROMPT_INPUT"
            v-model="text"
            size="form"
            class="flex-1"
            :type="current.secret ? 'password' : 'text'"
            data-testid="shell.dialog.input"
            @keydown.enter="answer(true)"
          />
          <CommonButton
            v-if="current.pick"
            type="button"
            variant="outline"
            data-testid="shell.dialog.pick"
            @click="pick"
            >{{ current.pick.label }}</CommonButton
          >
        </div>
      </div>
      <CommonAlertDialogFooter>
        <CommonAlertDialogCancel
          v-if="current.kind !== 'alert'"
          data-testid="shell.dialog.cancel"
          @click="answer(false)"
          >{{ t('shell.dialog.cancel') }}</CommonAlertDialogCancel
        >
        <CommonAlertDialogAction
          :class="
            (current.kind === 'confirm' && current.destructive) || execution?.danger
              ? commonButtonVariants({ variant: 'destructive', size: 'sm' })
              : ''
          "
          :disabled="!typedNameOk"
          data-testid="shell.dialog.confirm"
          @click="answer(true)"
        >
          <template v-if="current.kind === 'confirm'">
            <Trash2 v-if="current.destructive" class="size-3.5" aria-hidden="true" />
            <Check v-else class="size-3.5" aria-hidden="true" />
          </template>
          {{
            current.kind === 'confirm' || current.kind === 'prompt'
              ? current.confirmLabel
              : current.kind === 'execution'
                ? t('shell.dialog.execution.confirm')
                : t('shell.dialog.ok')
          }}
        </CommonAlertDialogAction>
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
