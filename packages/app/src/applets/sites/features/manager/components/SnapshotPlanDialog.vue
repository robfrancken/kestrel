<script setup lang="ts">
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { argvText } from '../composables/recipe-form';
import { useSiteSnapshotsStore } from '../stores/snapshots';

// The core's plan for restoring or removing one of a branch site's snapshots (capture and snapshot design §12, WP
// 13.19d): every statement and tool run as text (never HTML), the database it replaces, and the gate's answer, whose
// connection name is typed first when the gate says so. Confirm applies this plan and nothing else; the ladder asks
// after.
const { t } = useI18n();
const store = useSiteSnapshotsStore();
const shown = computed(() => store.dialog);
const typed = shallowRef('');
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
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t(`sites.snapshots.dialog.${shown.action}`, { name }) }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('sites.snapshots.dialog.description') }}</CommonDialogDescription>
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
      <ol class="grid max-h-[50vh] gap-2 overflow-auto" :aria-label="t('sites.snapshots.dialog.steps')">
        <li
          v-for="(step, n) in shown.plan.steps"
          :key="n"
          class="border-line grid gap-1.5 rounded-[var(--suite-radius-card)] border px-3 py-2"
          :data-testid="`sites.snapshots.dialog.step.${n}`"
        >
          <p class="text-text-1 text-sm break-words">{{ step.title }}</p>
          <pre
            v-if="step.sql !== null || step.argv !== null"
            class="bg-surface-2 text-text-2 overflow-auto rounded-md px-2 py-1.5 font-mono text-xs whitespace-pre-wrap"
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
          data-testid="sites.snapshots.dialog.typed"
        />
      </div>
      <CommonDialogFooter>
        <CommonButton variant="outline" data-testid="sites.snapshots.dialog.cancel" @click="store.close()">{{
          t('sites.snapshots.dialog.cancel')
        }}</CommonButton>
        <CommonButton
          :variant="shown.action === 'remove' || shown.plan.target?.replaced ? 'destructive' : 'default'"
          :disabled="store.busy || !typedOk"
          :title="why"
          data-testid="sites.snapshots.dialog.confirm"
          @click="store.confirm()"
          >{{ t(`sites.snapshots.dialog.confirm.${shown.action}`) }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
