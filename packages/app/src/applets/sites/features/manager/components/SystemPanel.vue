<script setup lang="ts">
import type { SystemChange, SystemChangeKind } from '@suite/contracts';
import { Cog, Globe, Lock, RotateCcw, Wifi } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonIconTile,
  CommonSwitch,
  type CommonStatusTone,
} from '@suite/ui-kit';
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import {
  fingerprintText,
  rowAction,
  rowNotes,
  rowState,
  SYSTEM_KINDS,
  undoOrder,
} from '../composables/system';
import { useSystemStore } from '../stores/system';

// System integration (local sites Phase 3 plan §3.2; UI design pass v2, board OutSystem): `.test` names, HTTPS through
// the local CA, and ports 80 and 443, each a card with its tile, its state as a badge and how this computer does it as
// chips. Preview shows the exact steps, and Turn on and Undo go through that same preview before anything changes.
// Where ports need no system change (macOS, Windows) the row is a switch, which says it changes every site's address
// and asks first. Undo everything, before uninstalling {brand}, undoes each change in reverse order. A row also says
// what its state means here: ports that are system-wide, browsers left out, a removal it can't see.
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
const TILES: Record<SystemChangeKind, { icon: Component; applet?: string; tone?: CommonStatusTone }> = {
  testNames: { icon: Globe, applet: 'sites' },
  caTrust: { icon: Lock, tone: 'success' },
  lowPorts: { icon: Wifi, tone: 'info' },
};

/** How this computer does it, and what it holds, as the row's chips. */
function chips(change: SystemChange): { text: string; title?: string; mono?: boolean }[] {
  const list: { text: string; title?: string; mono?: boolean }[] = [];
  if (change.mechanism)
    list.push({
      text: t(`sites.system.chip.${change.mechanism}`),
      title: t(`sites.system.mechanism.${change.mechanism}`),
    });
  const { names, fingerprint, nss } = change.detail;
  if (names && names.length > 0)
    list.push({
      text: t(
        'sites.system.detail.names',
        { names: names.slice(0, 3).join(', '), n: names.length },
        names.length,
      ),
    });
  if (fingerprint)
    list.push({
      text: t('sites.system.detail.fingerprint', { fingerprint: fingerprintText(fingerprint) }),
      mono: true,
    });
  if (nss) list.push({ text: t('sites.system.detail.nss', { n: nss }, nss) });
  return list;
}

const id = (change: SystemChange, part?: string): string =>
  `sites.system.${change.kind}${part === undefined ? '' : `.${part}`}`;
</script>

<template>
  <CommonDialog v-model:open="store.open">
    <CommonDialogContent v-if="store.open" class="sm:max-w-[660px]" data-testid="sites.system.panel">
      <CommonDialogHeader class="flex-row items-start gap-3 text-left">
        <CommonIconTile applet="sites" :size="40"><Cog aria-hidden="true" /></CommonIconTile>
        <div class="grid min-w-0 gap-1.5">
          <CommonDialogTitle>{{ t('sites.system.title') }}</CommonDialogTitle>
          <div class="flex flex-wrap gap-1.5">
            <CommonBadge tone="neutral" :dot="false">{{ t('sites.system.badge.optIn') }}</CommonBadge>
            <CommonBadge tone="success" :dot="false">{{ t('sites.system.badge.undoable') }}</CommonBadge>
          </div>
          <CommonDialogDescription class="sr-only">{{
            t('sites.system.description')
          }}</CommonDialogDescription>
        </div>
      </CommonDialogHeader>
      <p v-if="!store.loaded" class="text-text-3 text-sm">{{ t('sites.system.loading') }}</p>
      <ul v-else class="grid gap-2">
        <li
          v-for="change in rows"
          :key="change.kind"
          class="border-line grid gap-2.5 rounded-xl border px-4 py-3"
          :data-state="change.state"
          :data-testid="id(change)"
        >
          <div class="flex flex-wrap items-center gap-3">
            <CommonIconTile :applet="TILES[change.kind].applet" :tone="TILES[change.kind].tone" :size="40">
              <component :is="TILES[change.kind].icon" aria-hidden="true" />
            </CommonIconTile>
            <div class="grid min-w-0 flex-1 gap-1">
              <div class="flex flex-wrap items-center gap-2">
                <p class="text-text text-sm font-semibold">
                  {{ t(`sites.system.kind.${change.kind}.title`) }}
                </p>
                <CommonBadge :tone="TONES[rowState(change)]" dot :data-testid="id(change, 'state')">{{
                  t(`sites.system.state.${rowState(change)}`)
                }}</CommonBadge>
              </div>
              <div v-if="chips(change).length > 0" class="flex flex-wrap gap-1.5">
                <CommonChip
                  v-for="chip in chips(change)"
                  :key="chip.text"
                  :mono="chip.mono"
                  :title="chip.title"
                  class="max-w-full truncate"
                  >{{ chip.text }}</CommonChip
                >
              </div>
              <p class="text-text-3 text-xs">{{ t(`sites.system.kind.${change.kind}.description`) }}</p>
            </div>
            <div class="flex shrink-0 flex-wrap items-center gap-2">
              <CommonSwitch
                v-if="rowAction(change) === 'toggle'"
                :model-value="change.state !== 'off'"
                :disabled="store.busy"
                :title="busyWhy"
                :aria-label="t('sites.system.ports.toggle')"
                aria-describedby="sites-system-ports-hint"
                data-testid="sites.system.ports.toggle"
                @update:model-value="store.toggle(change.kind)"
              />
              <template v-else>
                <CommonButton
                  size="sm"
                  variant="ghost"
                  :disabled-reason="busyWhy"
                  :data-testid="id(change, 'preview')"
                  @click="store.look(change.kind)"
                  >{{ t('sites.system.preview') }}</CommonButton
                >
                <CommonButton
                  v-if="rowAction(change) === 'apply'"
                  size="sm"
                  :disabled-reason="
                    busyWhy ?? (change.available ? undefined : t('sites.system.why.unavailable'))
                  "
                  :data-testid="id(change, 'apply')"
                  @click="store.ask(change.kind, false)"
                  >{{ t('sites.system.applyAsk') }}</CommonButton
                >
                <CommonButton
                  v-else
                  size="sm"
                  variant="ghost"
                  :disabled-reason="busyWhy"
                  :data-testid="id(change, 'undo')"
                  @click="store.ask(change.kind, true)"
                  >{{ t('sites.system.undoAsk') }}</CommonButton
                >
                <CommonButton
                  v-if="store.pending.has(change.kind)"
                  size="sm"
                  variant="outline"
                  :disabled-reason="busyWhy"
                  :title="busyWhy ? undefined : t('sites.system.checkHint')"
                  :data-testid="id(change, 'check')"
                  @click="store.check(change.kind)"
                  >{{ t('sites.system.check') }}</CommonButton
                >
              </template>
            </div>
          </div>
          <p
            v-if="rowAction(change) === 'toggle'"
            id="sites-system-ports-hint"
            class="text-text-3 text-xs"
            data-testid="sites.system.ports.hint"
          >
            {{ t('sites.system.ports.hint') }}
          </p>
          <p
            v-for="note in rowNotes(change)"
            :key="note"
            class="bg-warning-soft text-warning rounded-[10px] px-3 py-2 text-xs"
            :data-testid="id(change, `note.${note}`)"
          >
            {{ t(`sites.system.note.${note}`) }}
          </p>
          <p
            v-if="change.problem"
            class="bg-danger-soft text-danger rounded-[10px] px-3 py-2 text-xs"
            role="alert"
          >
            {{ t(`sites.system.problem.${change.problem}`) }}
            <template v-if="rowState(change) === 'onProblem'">{{ t('sites.system.problemUndo') }}</template>
          </p>
        </li>
      </ul>
      <div v-if="undoable" class="flex flex-wrap items-center justify-end gap-3">
        <p class="text-text-3 min-w-0 flex-1 text-xs">{{ t('sites.system.undoAllHint') }}</p>
        <CommonButton
          size="sm"
          variant="ghost"
          :disabled-reason="busyWhy"
          data-testid="sites.system.undoAll"
          @click="store.askUndoAll()"
        >
          <RotateCcw class="size-3.5" aria-hidden="true" />
          {{ t('sites.system.undoAllAsk') }}
        </CommonButton>
      </div>
    </CommonDialogContent>
  </CommonDialog>
</template>
