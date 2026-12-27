<script setup lang="ts">
import {
  CommonAlertDialog,
  CommonAlertDialogCancel,
  CommonAlertDialogContent,
  CommonAlertDialogDescription,
  CommonAlertDialogFooter,
  CommonAlertDialogHeader,
  CommonAlertDialogTitle,
  CommonButton,
  CommonTypeToConfirm,
} from '@suite/ui-kit';
import { SECRET_NAME_PATTERN } from '@suite/contracts';
import { computed, shallowRef, watch } from 'vue';

import ExecutionConfirmHead from '#app/shared/components/ExecutionConfirmHead.vue';
import { executionDanger } from '#app/shared/execution-danger';
import { visibleControls } from '#app/shared/controls';
import { cellText } from '#app/shared/foreign-keys/cell-text';

import type { ConfirmQueue, ExecutionRequest, Pending } from '../composables/confirm-queue';
import { useSafetyContext } from '../composables/context';
import { actionKey, headingKey, originKey } from '../composables/reasons';
import StatementList from './StatementList.vue';

// The rich executionConfirm dialog (WP 2.6 item 1, SAFE-1, SAFE-2). Default focus is Cancel; with
// `requireTypedName`, nothing confirms (button, Enter, double-click) until the exact connection name is typed. A team
// floor that asked for more (suite principles §4.3) gets one line naming the Project environment. A caller's `note`
// shows under the origin line, as text, and its `action` names the confirm button. A kill (WP 5.10) names the session
// it stops: its id, user, database and statement, which another session wrote, so they show as text with their bidi
// and control characters made visible. UI-33 (board PatDialogs, Production): the shared ExecutionConfirmHead (a shield
// tile, red by the shared executionDanger rule, then the environment, the statement count and "Destructive" as badges),
// and the name typed into CommonTypeToConfirm (red ring, N/M counter). The gate's rules are unchanged: what must be typed, and when, come from
// the request.
const props = defineProps<{ queue: ConfirmQueue<ExecutionRequest> }>();
const ctx = useSafetyContext();
const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);

const current = computed<Pending<ExecutionRequest> | null>(() => props.queue.items.value[0] ?? null);
const typed = shallowRef('');

watch(
  current,
  (item, previous) => {
    if (item?.id === previous?.id) return;
    typed.value = '';
    ctx.context.set('focus', item ? 'dialog' : 'other');
  },
  { immediate: true },
);

const request = computed(() => current.value?.request ?? null);
const params = computed(() => {
  const r = request.value;
  return r
    ? {
        count: r.statements.length,
        connection: r.connectionName,
        environment: t(`safety.environmentName.${r.environment}`),
      }
    : {};
});
/**
 * The values a run sends (WP 5.13, Q6), as text with controls made visible; a secret-looking name's value is masked,
 * as history and the console log never hold it either.
 */
const paramRows = computed(() =>
  Object.entries(request.value?.params ?? {}).map(([key, value]) => ({
    key,
    value: SECRET_NAME_PATTERN.test(key)
      ? t('safety.confirm.paramHidden')
      : visibleControls(cellText(value).text),
  })),
);
/** "Session 4101 · shop_app · shop": what the server said about the session a kill stops. */
const processSession = computed(() => {
  const process = request.value?.process;
  if (!process) return '';
  return [t('safety.confirm.process.session', { id: process.id }), process.user, process.database]
    .filter((part): part is string => part !== null && part !== '')
    .map(visibleControls)
    .join(' · ');
});
const canConfirm = computed(
  () =>
    request.value !== null &&
    (!request.value.requireTypedName || typed.value === request.value.connectionName),
);
// UI clarity: why the confirm button is disabled, or null when it isn't.
const confirmBlocked = computed(() => {
  const r = request.value;
  if (r === null || !r.requireTypedName || typed.value === r.connectionName) return null;
  return typed.value === ''
    ? t('safety.confirm.blocked.typeName', { name: r.connectionName })
    : t('safety.confirm.blocked.mismatch', { name: r.connectionName });
});
/** Red for production or a statement that destroys data: the shared rule, as the head's tile shows it. */
const destructive = computed(() => (request.value ? executionDanger(request.value).danger : false));

function answer(ok: boolean): void {
  const item = current.value;
  if (!item) return;
  props.queue.answer(item.id, ok && canConfirm.value);
}

function confirm(): void {
  if (canConfirm.value) answer(true);
}

// Closing (Escape, Cancel) answers "no", only if the same request is still showing once the click handlers ran.
function dismissed(): void {
  const id = current.value?.id;
  queueMicrotask(() => {
    if (id !== undefined && current.value?.id === id) answer(false);
  });
}

function focusCancel(event: Event): void {
  event.preventDefault();
  document.querySelector<HTMLElement>('[data-testid="safety.confirm.cancel"]')?.focus();
}
</script>

<template>
  <CommonAlertDialog :open="current !== null" @update:open="(open: boolean) => !open && dismissed()">
    <CommonAlertDialogContent
      v-if="current && request"
      :key="current.id"
      class="sm:max-w-2xl"
      data-testid="safety.confirm.dialog"
      @open-auto-focus="focusCancel"
    >
      <CommonAlertDialogHeader>
        <ExecutionConfirmHead
          :environment="request.environment"
          :statements="request.statements"
          test-id-prefix="safety.confirm"
          :t="t"
        >
          <CommonAlertDialogTitle>
            <span data-testid="safety.confirm.heading">{{ t(headingKey(request.origin), params) }}</span>
          </CommonAlertDialogTitle>
        </ExecutionConfirmHead>
        <CommonAlertDialogDescription class="text-text-2" data-testid="safety.confirm.origin">{{
          t(originKey(request.origin))
        }}</CommonAlertDialogDescription>
        <p v-if="request.note" class="text-sm" role="note" data-testid="safety.confirm.note">
          {{ request.note }}
        </p>
      </CommonAlertDialogHeader>
      <section
        v-if="request.process"
        class="bg-surface-1 border-line grid gap-1 rounded-xl border p-2.5"
        :aria-label="t('safety.confirm.process.label')"
        data-testid="safety.confirm.process"
      >
        <p class="text-sm font-medium" data-testid="safety.confirm.processSession">{{ processSession }}</p>
        <pre
          v-if="request.process.query !== null"
          dir="ltr"
          class="overflow-x-auto font-mono text-xs whitespace-pre-wrap"
          style="unicode-bidi: isolate"
          data-testid="safety.confirm.processQuery"
          >{{ visibleControls(request.process.query) }}</pre>
        <p
          v-if="request.process.queryTruncated"
          class="text-text-2 text-xs"
          data-testid="safety.confirm.processTruncated"
        >
          {{ t('safety.confirm.process.truncated') }}
        </p>
      </section>
      <StatementList :statements="request.statements" :t="t" />
      <div v-if="paramRows.length > 0" class="grid gap-1" data-testid="safety.confirm.params">
        <p class="text-text-2 text-xs">{{ t('safety.confirm.params') }}</p>
        <ul class="grid gap-0.5 font-mono text-xs [overflow-wrap:anywhere]">
          <li v-for="row in paramRows" :key="row.key" data-testid="safety.confirm.param">
            <span class="text-text-2">{{ row.key }}</span> {{ row.value }}
          </li>
        </ul>
      </div>
      <p v-if="request.teamFloor" class="text-sm" data-testid="safety.confirm.teamFloor">
        {{
          t(`safety.confirm.teamFloor.${request.teamFloor.rung === 'typed' ? 'typed' : 'confirm'}`, {
            project: request.teamFloor.projectName,
            environment: request.teamFloor.environmentKey,
          })
        }}
      </p>
      <div v-if="request.requireTypedName" class="grid gap-1.5">
        <p class="text-sm" data-testid="safety.confirm.typedExplanation">
          {{
            t(
              request.teamFloor?.rung === 'typed'
                ? 'safety.confirm.typedExplanationTeam'
                : 'safety.confirm.typedExplanation',
              { name: request.connectionName },
            )
          }}
        </p>
        <CommonTypeToConfirm
          id="safety-confirm-typed"
          v-model="typed"
          :expected="request.connectionName"
          :label="t('safety.confirm.typedLabel')"
          :placeholder="request.connectionName"
          data-testid="safety.confirm.typedName"
          @keydown.enter.prevent="confirm()"
        />
      </div>
      <CommonAlertDialogFooter>
        <!-- Only once something is typed: before, the line above the field already says what to type. -->
        <p
          v-if="confirmBlocked && typed !== ''"
          class="text-text-2 self-center text-xs sm:mr-auto"
          data-testid="safety.confirm.disabledReason"
        >
          {{ confirmBlocked }}
        </p>
        <CommonAlertDialogCancel data-testid="safety.confirm.cancel" @click="answer(false)">{{
          t('safety.confirm.cancel')
        }}</CommonAlertDialogCancel>
        <CommonButton
          :variant="destructive ? 'destructive' : 'default'"
          :disabled="!canConfirm"
          :disabled-reason="confirmBlocked"
          data-testid="safety.confirm.confirm"
          @click="confirm()"
          >{{ request.action ?? t(actionKey(request.origin), params) }}</CommonButton
        >
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
