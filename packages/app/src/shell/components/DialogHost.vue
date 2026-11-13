<script setup lang="ts">
import { Check, CircleHelp, ShieldAlert, ShieldCheck, Trash2 } from '@lucide/vue';
import {
  CommonAlertDialog,
  CommonAlertDialogAction,
  CommonAlertDialogCancel,
  CommonAlertDialogContent,
  CommonAlertDialogDescription,
  CommonAlertDialogFooter,
  CommonAlertDialogHeader,
  CommonAlertDialogTitle,
  CommonBadge,
  CommonChip,
  CommonIconTile,
  CommonInput,
  CommonLabel,
  CommonTypeToConfirm,
  commonButtonVariants,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import type { DialogRequest } from '#app/services/dialogs';
import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useShellInternal } from '../use-shell';

// Shows the DialogService's requests one at a time (spec 02 §9.3), including the default execution confirmation. A
// confirm (UI design pass v2, board PatDialogs) has a tile over its question, Cancel and a button that names the
// action; a destructive one has a red bin tile and a red button. The execution confirm (board PatDialogs, Production,
// as the database's own ConfirmDialog draws it) has a shield tile, red on production or for a destructive statement,
// the environment, the statement count and "Destructive" as badges, and the name typed into CommonTypeToConfirm; Run
// stays pale until it matches.
const shell = useShellInternal();
const { t } = useI18n();
const current = computed<DialogRequest | null>(() => shell.dialogs.queue.value[0] ?? null);
const text = shallowRef('');

watch(current, (request) => {
  text.value = request?.kind === 'prompt' ? request.initial : '';
  shell.context.set('focus', request ? 'dialog' : 'other');
});

/** The execution confirm's danger: production, or a statement that destroys data. */
const execution = computed(() => {
  const request = current.value;
  if (request?.kind !== 'execution') return null;
  const destructive = request.request.statements.some((statement) => statement.classification.destructive);
  return { destructive, danger: destructive || request.request.environment === 'production' };
});

const typedNameOk = computed(() => {
  const request = current.value;
  return (
    request?.kind !== 'execution' ||
    !request.request.requireTypedName ||
    text.value === request.request.connectionName
  );
});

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
    <CommonAlertDialogContent v-if="current" data-testid="shell.dialog">
      <template v-if="current.kind === 'execution' && execution">
        <CommonAlertDialogHeader class="text-left">
          <CommonIconTile
            :size="40"
            :tone="execution.danger ? 'danger' : 'info'"
            class="mb-1 self-start"
            data-testid="shell.dialog.tile"
          >
            <ShieldAlert v-if="execution.danger" aria-hidden="true" />
            <ShieldCheck v-else aria-hidden="true" />
          </CommonIconTile>
          <CommonAlertDialogTitle>{{
            t(
              'shell.dialog.execution.title',
              { count: current.request.statements.length },
              current.request.statements.length,
            )
          }}</CommonAlertDialogTitle>
          <div class="flex flex-wrap items-center gap-1.5" data-testid="shell.dialog.badges">
            <EnvironmentBadge :environment="current.request.environment" />
            <CommonChip>{{
              t(
                'shell.dialog.execution.count',
                { count: current.request.statements.length },
                current.request.statements.length,
              )
            }}</CommonChip>
            <CommonBadge v-if="execution.destructive" tone="danger" :dot="false">{{
              t('shell.dialog.execution.destructive')
            }}</CommonBadge>
          </div>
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
          v-if="current.kind === 'confirm'"
          :size="40"
          :tone="current.destructive ? 'danger' : 'info'"
          class="mb-1 self-start"
          data-testid="shell.dialog.tile"
        >
          <Trash2 v-if="current.destructive" aria-hidden="true" />
          <CircleHelp v-else aria-hidden="true" />
        </CommonIconTile>
        <CommonAlertDialogTitle>{{ current.title }}</CommonAlertDialogTitle>
        <CommonAlertDialogDescription v-if="current.kind !== 'prompt'">{{
          current.message
        }}</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <div v-if="current.kind === 'prompt'" class="grid gap-1.5">
        <CommonLabel for="shell-dialog-input">{{ current.label }}</CommonLabel>
        <CommonInput
          id="shell-dialog-input"
          v-model="text"
          :type="current.secret ? 'password' : 'text'"
          data-testid="shell.dialog.input"
          @keydown.enter="answer(true)"
        />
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
              ? commonButtonVariants({ variant: 'destructive' })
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
