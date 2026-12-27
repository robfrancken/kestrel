<script setup lang="ts">
import { ArrowRight, Check, Cpu, KeyRound, Layers, Lock, TriangleAlert } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonIconTile,
  CommonLabel,
  CommonListCard,
  CommonListRow,
  CommonNativeSelect,
  CommonNativeSelectOption,
  CommonSpinner,
  CommonStatTile,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useMenuDialogFocus } from '#app/shared/focus';

import { extensionsState, parityRows } from '../composables/parity';
import { useProject } from '../composables/project';
import { useParityStore } from '../stores/parity';
import { useSitesStore } from '../stores/sites';

// Parity with the server (local sites Phase 3 plan §3.5, workflow 12, PR 17; UI design pass v2, board OutCompare): a
// local site against an environment's server, by `.env` key names and whether each is set, PHP's version and the
// extensions that differ, as Differ and Match tiles, a list of the differences (here → there, and how serious) and the
// matches as chips. No value is ever
// shown, as none reaches the app. Opening it reads nothing: Compare opens the SSH session, which may ask about the
// server's host key or for a password (review of #360). Trouble reads plainly: no linked server, no deploy recipe,
// couldn't read the server, no readable .env; extensions are "not compared" unless both PHPs are known.
const { t } = useI18n();
/** Opened from a menu (the site's ···), it returns focus to the menu's trigger (the keyboard hunt of 2026-11-18). */
const menuFocus = useMenuDialogFocus();
const store = useParityStore();
const sites = useSitesStore();
const project = useProject(() => store.query?.projectId ?? null);
const environments = computed(() => project.value?.environments.filter((env) => env.tag !== 'local') ?? []);
const siteName = computed(() => {
  const id = store.query?.siteId;
  const named = store.result?.site?.name ?? (id === undefined ? undefined : sites.byId(id)?.name);
  return named ?? project.value?.name ?? '';
});
const environmentName = computed(
  () =>
    environments.value.find((env) => env.key === store.query?.environmentKey)?.name ??
    store.query?.environmentKey ??
    '',
);
const result = computed(() => store.result);
const extensions = computed(() => (result.value === null ? null : extensionsState(result.value)));
const rows = computed(() => (result.value === null ? { differ: [], match: [] } : parityRows(result.value)));
const DIFF_ICONS = { php: Cpu, extension: Layers, env: KeyRound } as const;
/** A side's value in words: a version as it is; set, empty, missing, unknown, yes from the locale. */
const sideText = (value: string | null): string =>
  value === null
    ? t('sites.parity.unknown')
    : ['set', 'empty', 'missing', 'unknown', 'yes'].includes(value)
      ? t(`sites.parity.state.${value}`)
      : value;
</script>

<template>
  <CommonDialog :open="store.query !== null" @update:open="(open: boolean) => !open && store.close()">
    <CommonDialogContent
      v-if="store.query"
      class="sm:max-w-2xl"
      data-testid="sites.parity.view"
      @open-auto-focus="menuFocus.onOpen()"
      @close-auto-focus="menuFocus.onClose"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          t('sites.parity.title', { site: siteName, environment: environmentName })
        }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('sites.parity.description') }}</CommonDialogDescription>
      </CommonDialogHeader>

      <!-- The label over the row, so Compare stands as tall as the field beside it. -->
      <div class="grid gap-1.5">
        <CommonLabel for="sites-parity-environment">{{ t('sites.parity.environment') }}</CommonLabel>
        <div class="flex flex-wrap gap-3">
          <CommonNativeSelect
            id="sites-parity-environment"
            size="form"
            :model-value="store.query.environmentKey"
            class="w-48"
            data-testid="sites.parity.environment"
            @change="store.setEnvironment(($event.target as HTMLSelectElement).value)"
          >
            <CommonNativeSelectOption v-for="env in environments" :key="env.key" :value="env.key">{{
              env.name
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
          <CommonButton
            class="h-auto"
            :disabled-reason="store.comparing ? t('sites.parity.why.comparing') : undefined"
            data-testid="sites.parity.refresh"
            @click="store.compare()"
          >
            <CommonSpinner v-if="store.comparing" class="size-3.5" aria-hidden="true" />
            {{ t(result ? 'sites.parity.compareAgain' : 'sites.parity.compare') }}
          </CommonButton>
        </div>
      </div>
      <p v-if="!result" class="text-text-2 text-xs">{{ t('sites.parity.connects') }}</p>

      <!-- Focusable, so the keyboard can scroll a comparison taller than the dialog. -->
      <div
        v-if="result"
        class="focus-visible:ring-ring grid max-h-[60vh] gap-3 overflow-auto rounded-sm outline-none focus-visible:ring-2"
        tabindex="0"
        role="region"
        :aria-label="t('sites.parity.title')"
        data-testid="sites.parity.result"
      >
        <ul
          v-if="result.problems.length > 0"
          class="bg-warning-soft text-warning grid gap-1 rounded-[10px] px-3 py-2 text-xs"
          data-testid="sites.parity.problem"
          role="status"
        >
          <li v-for="problem in result.problems" :key="problem">
            {{ t(`sites.parity.problem.${problem}`) }}
          </li>
        </ul>

        <div class="grid grid-cols-2 gap-3">
          <CommonStatTile :value="rows.differ.length" :label="t('sites.parity.differ')" tone="warning">
            <template #icon><TriangleAlert aria-hidden="true" /></template>
          </CommonStatTile>
          <CommonStatTile :value="rows.match.length" :label="t('sites.parity.match')" tone="success">
            <template #icon><Check aria-hidden="true" /></template>
          </CommonStatTile>
        </div>

        <p class="text-text-2 text-xs" data-testid="sites.parity.php">
          {{
            t(`sites.parity.php.${result.php.match}`, {
              local: result.php.local ?? t('sites.parity.unknown'),
              server: result.php.server ?? t('sites.parity.unknown'),
            })
          }}
          <span data-testid="sites.parity.extensions">{{ t(`sites.parity.extensions.${extensions}`) }}</span>
        </p>

        <CommonListCard
          v-if="rows.differ.length > 0"
          :title="t('sites.parity.differ')"
          :count="rows.differ.length"
        >
          <ul>
            <li
              v-for="row in rows.differ"
              :key="row.id"
              :data-changed="row.kind === 'env' ? 'true' : undefined"
              :data-testid="
                row.kind === 'env' ? `sites.parity.env.${row.name}` : `sites.parity.diff.${row.id}`
              "
            >
              <CommonListRow>
                <template #lead>
                  <CommonIconTile :size="32" :tone="row.severity"
                    ><component :is="DIFF_ICONS[row.kind]" aria-hidden="true"
                  /></CommonIconTile>
                </template>
                <template #title>
                  <span :class="row.kind === 'php' ? '' : 'font-mono text-[13px]'">{{
                    row.kind === 'env' ? t('sites.parity.inEnv', { key: row.name }) : row.name
                  }}</span>
                </template>
                <template #meta>
                  <CommonChip mono>{{
                    t('sites.parity.hereValue', { value: sideText(row.here) })
                  }}</CommonChip>
                  <ArrowRight class="text-text-3 size-3" aria-hidden="true" />
                  <CommonChip mono>{{
                    t('sites.parity.thereValue', { value: sideText(row.there) })
                  }}</CommonChip>
                </template>
                <template #trailing>
                  <CommonBadge :tone="row.severity">{{
                    t(`sites.parity.severity.${row.severity}`)
                  }}</CommonBadge>
                </template>
              </CommonListRow>
            </li>
          </ul>
        </CommonListCard>

        <CommonCard v-if="rows.match.length > 0" class="flex-row flex-wrap items-center gap-2 px-4 py-3">
          <CommonIconTile :size="30" tone="success"><Check aria-hidden="true" /></CommonIconTile>
          <span class="text-text mr-1 text-sm font-semibold">{{ t('sites.parity.match') }}</span>
          <CommonChip
            v-for="name in rows.match"
            :key="name"
            mono
            :data-changed="name.startsWith('PHP') ? undefined : 'false'"
            :data-testid="name.startsWith('PHP') ? undefined : `sites.parity.env.${name}`"
            >{{ name }}</CommonChip
          >
        </CommonCard>

        <p v-if="result.localEnv === 'missing'" class="text-text-2 text-xs">
          {{ t('sites.parity.localEnvMissing') }}
        </p>
        <p v-if="result.serverEnv === 'missing'" class="text-text-2 text-xs">
          {{ t('sites.parity.serverEnvMissing') }}
        </p>
        <p v-else-if="result.serverEnv === 'unknown'" class="text-text-2 text-xs">
          {{ t('sites.parity.serverEnvUnknown') }}
        </p>
        <p v-if="result.truncated" class="text-text-3 text-xs">{{ t('sites.parity.truncated') }}</p>
        <p
          class="bg-neutral-soft text-text-2 inline-flex items-center gap-2 justify-self-start rounded-[10px] px-3 py-2 text-xs"
        >
          <Lock class="size-3.5 shrink-0" aria-hidden="true" />
          {{ t('sites.parity.readOnly') }}
        </p>
      </div>
    </CommonDialogContent>
  </CommonDialog>
</template>
