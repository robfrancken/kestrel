<script setup lang="ts">
import type { SystemChange } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonSwitch,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import {
  fingerprintText,
  rowAction,
  rowNotes,
  rowState,
  SYSTEM_KINDS,
  undoOrder,
} from '../composables/system';
import { useSystemStore } from '../stores/system';

// System integration (local sites Phase 3 plan §3.2): `.test` names, HTTPS through the local CA, and ports 80 and 443.
// Each row says whether it is on, how this computer does it, and what is wrong; Preview shows the exact steps, and Turn
// on and Undo go through that same preview before anything changes. Where ports need no system change (macOS,
// Windows) the row is a toggle, which says it changes every site's address and asks first. Undo everything, before
// uninstalling {brand}, undoes each change in reverse order. A row also says what its state means here: ports that
// are system-wide, browsers left out, a removal it can't see.
const { t } = useI18n();
const store = useSystemStore();
const rows = computed(() =>
  SYSTEM_KINDS.map((kind) => store.changes.find((change) => change.kind === kind)).filter(
    (change): change is SystemChange => change !== undefined,
  ),
);
const undoable = computed(() => undoOrder(store.changes).length > 0);
// Why the buttons are off (UI clarity, pass 2): their tooltip says so.
const busyWhy = computed(() => (store.busy ? t('sites.why.busy') : undefined));

const TONES = { off: 'neutral', on: 'success', onProblem: 'warning', drifted: 'warning' } as const;

function details(change: SystemChange): string {
  const parts: string[] = [];
  if (change.mechanism) parts.push(t(`sites.system.mechanism.${change.mechanism}`));
  const { names, fingerprint, nss } = change.detail;
  if (names && names.length > 0)
    parts.push(
      t('sites.system.detail.names', { names: names.slice(0, 3).join(', '), n: names.length }, names.length),
    );
  if (fingerprint)
    parts.push(t('sites.system.detail.fingerprint', { fingerprint: fingerprintText(fingerprint) }));
  if (nss) parts.push(t('sites.system.detail.nss', { n: nss }, nss));
  return parts.join(t('sites.system.separator'));
}

const id = (change: SystemChange, part?: string): string =>
  `sites.system.${change.kind}${part === undefined ? '' : `.${part}`}`;
</script>

<template>
  <CommonDialog v-model:open="store.open">
    <CommonDialogContent v-if="store.open" class="sm:max-w-xl" data-testid="sites.system.panel">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('sites.system.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('sites.system.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <p v-if="!store.loaded" class="text-text-3 text-sm">{{ t('sites.system.loading') }}</p>
      <ul v-else class="divide-border divide-y">
        <li
          v-for="change in rows"
          :key="change.kind"
          class="grid gap-1.5 py-3"
          :data-state="change.state"
          :data-testid="id(change)"
        >
          <div class="flex items-start gap-3">
            <div class="min-w-0 flex-1">
              <p class="text-text-1 text-sm font-medium">{{ t(`sites.system.kind.${change.kind}.title`) }}</p>
              <p class="text-text-3 text-xs">{{ t(`sites.system.kind.${change.kind}.description`) }}</p>
            </div>
            <StatusPill
              :tone="TONES[rowState(change)]"
              :label="t(`sites.system.state.${rowState(change)}`)"
              :data-testid="id(change, 'state')"
            />
          </div>
          <p v-if="details(change)" class="text-text-2 text-xs break-words">{{ details(change) }}</p>
          <p
            v-for="note in rowNotes(change)"
            :key="note"
            class="text-text-2 text-xs"
            :data-testid="id(change, `note.${note}`)"
          >
            {{ t(`sites.system.note.${note}`) }}
          </p>
          <p v-if="change.problem" class="text-danger text-xs" role="alert">
            {{ t(`sites.system.problem.${change.problem}`) }}
            <template v-if="rowState(change) === 'onProblem'">{{ t('sites.system.problemUndo') }}</template>
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <template v-if="rowAction(change) === 'toggle'">
              <CommonSwitch
                :id="`sites-system-${change.kind}`"
                :model-value="change.state !== 'off'"
                :disabled="store.busy"
                :title="busyWhy"
                aria-describedby="sites-system-ports-hint"
                data-testid="sites.system.ports.toggle"
                @update:model-value="store.toggle(change.kind)"
              />
              <label :for="`sites-system-${change.kind}`" class="text-text-2 text-sm">{{
                t('sites.system.ports.toggle')
              }}</label>
              <p
                id="sites-system-ports-hint"
                class="text-text-3 w-full text-xs"
                data-testid="sites.system.ports.hint"
              >
                {{ t('sites.system.ports.hint') }}
              </p>
            </template>
            <template v-else>
              <CommonButton
                size="sm"
                variant="ghost"
                :disabled="store.busy"
                :title="busyWhy"
                :data-testid="id(change, 'preview')"
                @click="store.look(change.kind)"
                >{{ t('sites.system.preview') }}</CommonButton
              >
              <CommonButton
                v-if="rowAction(change) === 'apply'"
                size="sm"
                :disabled="store.busy || !change.available"
                :title="busyWhy ?? (change.available ? undefined : t('sites.system.why.unavailable'))"
                :data-testid="id(change, 'apply')"
                @click="store.ask(change.kind, false)"
                >{{ t('sites.system.applyAsk') }}</CommonButton
              >
              <CommonButton
                v-else
                size="sm"
                variant="outline"
                :disabled="store.busy"
                :title="busyWhy"
                :data-testid="id(change, 'undo')"
                @click="store.ask(change.kind, true)"
                >{{ t('sites.system.undoAsk') }}</CommonButton
              >
              <CommonButton
                v-if="store.pending.has(change.kind)"
                size="sm"
                variant="outline"
                :disabled="store.busy"
                :title="busyWhy ?? t('sites.system.checkHint')"
                :data-testid="id(change, 'check')"
                @click="store.check(change.kind)"
                >{{ t('sites.system.check') }}</CommonButton
              >
            </template>
          </div>
        </li>
      </ul>
      <div v-if="undoable" class="border-line flex flex-wrap items-center gap-3 border-t pt-3">
        <p class="text-text-3 min-w-0 flex-1 text-xs">{{ t('sites.system.undoAllHint') }}</p>
        <CommonButton
          size="sm"
          variant="outline"
          :disabled="store.busy"
          :title="busyWhy"
          data-testid="sites.system.undoAll"
          @click="store.askUndoAll()"
          >{{ t('sites.system.undoAllAsk') }}</CommonButton
        >
      </div>
    </CommonDialogContent>
  </CommonDialog>
</template>
