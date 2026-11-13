<script setup lang="ts">
import { RotateCcw, Trash2 } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonIconTile,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { argvText } from '../composables/recipe-form';
import { useSiteSnapshotsStore } from '../stores/snapshots';

// The core's plan for restoring or removing one of a branch site's snapshots (capture and snapshot design §12, WP
// 13.19d; UI design pass v2, board OutSnapshotRestore): a danger tile when it replaces or removes data, "Replaces the whole database" and the database as a
// chip, then "What runs" as numbered steps: every statement and tool run as text (never HTML), the database it replaces, and the gate's answer, whose
// connection name is typed first when the gate says so. Confirm applies this plan and nothing else; the ladder asks
// after.
const { t } = useI18n();
const store = useSiteSnapshotsStore();
const shown = computed(() => store.dialog);
const typed = shallowRef('');
/** A removal, or a restore that replaces the database: red. */
const danger = computed(
  () => shown.value?.action === 'remove' || shown.value?.plan.target?.replaced === true,
);
watch(shown, () => (typed.value = ''));

const name = computed(() => {
  const snapshot = shown.value?.snapshot;
  return snapshot ? (snapshot.label ?? t(`sites.snapshots.origin.${snapshot.origin}`)) : '';
});
const confirmation = computed(() => shown.value?.plan.confirmation ?? null);
const typedOk = computed(
  () => !confirmation.value?.requireTypedName || typed.value === confirmation.value.connectionName,
);
// Why the confirm is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const why = computed(() => {
  if (store.busy) return t('sites.why.busy');
  return typedOk.value
    ? undefined
    : t('sites.snapshots.dialog.why.typed', { name: confirmation.value?.connectionName ?? '' });
});
</script>

<template>
  <CommonDialog :open="shown !== null" @update:open="(open: boolean) => !open && store.close()">
    <CommonDialogContent v-if="shown" class="sm:max-w-2xl" data-testid="sites.snapshots.dialog">
      <CommonDialogHeader class="flex-row items-start gap-3 text-left">
        <!-- A tile only when the step replaces or removes data: a warning, not decoration. -->
        <CommonIconTile v-if="danger" :size="40" tone="danger">
          <Trash2 v-if="shown.action === 'remove'" aria-hidden="true" />
          <RotateCcw v-else aria-hidden="true" />
        </CommonIconTile>
        <div class="grid min-w-0 gap-1.5">
          <CommonDialogTitle>{{ t(`sites.snapshots.dialog.${shown.action}`, { name }) }}</CommonDialogTitle>
          <div v-if="shown.plan.target" class="flex flex-wrap items-center gap-1.5">
            <CommonBadge v-if="shown.plan.target.replaced" tone="danger">{{
              t('sites.snapshots.dialog.replacesBadge')
            }}</CommonBadge>
            <CommonChip mono>{{ shown.plan.target.database }}</CommonChip>
          </div>
          <CommonDialogDescription>{{ t('sites.snapshots.dialog.description') }}</CommonDialogDescription>
        </div>
      </CommonDialogHeader>
      <p
        v-if="shown.changed"
        class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-2 text-sm"
        role="alert"
        data-testid="sites.snapshots.dialog.changed"
      >
        {{ t('sites.snapshots.dialog.changed') }}
      </p>
      <p
        v-if="shown.plan.target"
        :class="shown.plan.target.replaced ? 'text-warning' : 'text-text-2'"
        class="text-sm"
        data-testid="sites.snapshots.dialog.target"
      >
        {{
          t(shown.plan.target.replaced ? 'sites.snapshots.dialog.replaces' : 'sites.snapshots.dialog.into', {
            database: shown.plan.target.database,
            connection: shown.plan.target.connectionName,
          })
        }}
      </p>
      <p class="text-text-3 text-xs font-medium tracking-wide uppercase">
        {{ t('sites.snapshots.dialog.whatRuns') }}
      </p>
      <ol
        class="divide-line-faint grid max-h-[50vh] divide-y overflow-auto"
        :aria-label="t('sites.snapshots.dialog.steps')"
      >
        <li
          v-for="(step, n) in shown.plan.steps"
          :key="n"
          class="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1.5 py-2"
          :data-testid="`sites.snapshots.dialog.step.${n}`"
        >
          <span
            class="bg-neutral-soft text-text-2 grid size-6 place-items-center rounded-md text-xs tabular-nums"
            >{{ n + 1 }}</span
          >
          <p class="text-text text-sm break-words">{{ step.title }}</p>
          <pre
            v-if="step.sql !== null || step.argv !== null"
            class="bg-surface-2 text-text-2 col-start-2 overflow-auto rounded-md px-2 py-1.5 font-mono text-xs whitespace-pre-wrap"
            v-text="step.sql ?? argvText(step.argv ?? [])"
          />
        </li>
      </ol>
      <div v-if="confirmation?.requireTypedName" class="grid gap-1.5">
        <CommonLabel for="sites-snapshots-typed">{{
          t('sites.snapshots.dialog.typed', { name: confirmation.connectionName })
        }}</CommonLabel>
        <CommonInput
          id="sites-snapshots-typed"
          v-model="typed"
          autocomplete="off"
          class="font-mono"
          :aria-invalid="typed !== '' && !typedOk ? true : undefined"
          data-testid="sites.snapshots.dialog.typed"
        />
      </div>
      <CommonDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="sites.snapshots.dialog.cancel"
          @click="store.close()"
          >{{ t('sites.snapshots.dialog.cancel') }}</CommonButton
        >
        <CommonButton
          :variant="danger ? 'destructive' : 'default'"
          :disabled-reason="why"
          data-testid="sites.snapshots.dialog.confirm"
          @click="store.confirm()"
        >
          <Trash2 v-if="shown.action === 'remove'" class="size-3.5" aria-hidden="true" />
          <RotateCcw v-else class="size-3.5" aria-hidden="true" />
          {{ t(`sites.snapshots.dialog.confirm.${shown.action}`) }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
