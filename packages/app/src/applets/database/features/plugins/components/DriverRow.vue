<script setup lang="ts">
import { Database } from '@lucide/vue';
import { CommonButton, CommonCard, CommonChip, CommonIconTile } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import type { DriverActions } from '../composables/actions';
import { actionsOf, claimsOf, newestVersion, rowConformance, type DriverRow } from '../composables/catalog';
import ConformanceChip from './ConformanceChip.vue';
import DriverDetails from './DriverDetails.vue';

// One driver on the Drivers page (WP 5.2 plan §3.9): name, version, engines and publisher; chips for an update, a
// revoked or unavailable driver (with the core's message as text) and conformance; then what can be done with it.
// Settings v2 (board SetDrivers): a card with an engine tile, the version as a mono chip, and the conformance badge.
const props = defineProps<{ row: DriverRow; actions: DriverActions }>();
const { t } = useI18n();
const open = shallowRef(false);

const base = computed(() => `plugins.row.${props.row.id}`);
const can = computed(() => actionsOf(props.row));
const version = computed(() => props.row.installed?.version ?? newestVersion(props.row)?.version ?? '');
const engines = computed(() => (claimsOf(props.row)?.engines ?? []).map((e) => e.displayName).join(', '));
const publisher = computed(() =>
  props.row.installed
    ? (props.row.installed.publisher?.name ?? null)
    : (props.row.listing?.publisher.name ?? null),
);
/** Why an installed driver can't run, or why the newest listed version can't be installed here. */
const status = computed(() => {
  const unavailable = props.row.installed?.unavailable;
  if (unavailable)
    return unavailable.reason === 'revoked'
      ? t('plugins.row.revoked', { message: unavailable.message })
      : `${t('plugins.row.unavailable', { reason: t(`plugins.unavailable.${unavailable.reason}`) })} ${unavailable.message}`;
  return null;
});
const notInstallable = computed(() => {
  const newest = newestVersion(props.row);
  return props.row.installed === null && newest && !newest.installable.ok ? newest.installable.message : null;
});
</script>

<template>
  <li class="flex min-w-0" :data-testid="base">
    <CommonCard class="min-w-0 flex-1 gap-2 p-4">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <CommonIconTile applet="database" :size="40"><Database aria-hidden="true" /></CommonIconTile>
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="flex flex-wrap items-center gap-2">
            <span class="text-text font-semibold" translate="no" :data-testid="`${base}.name`">{{
              row.name
            }}</span>
            <CommonChip mono :data-testid="`${base}.version`">{{
              t('plugins.row.version', { version })
            }}</CommonChip>
          </span>
          <span v-if="engines" class="text-text-2 text-xs" translate="no">{{
            t('plugins.row.engines', { engines })
          }}</span>
          <span class="text-text-2 text-xs" :data-testid="`${base}.publisher`">{{
            publisher === null
              ? t('plugins.row.unknownPublisher')
              : t('plugins.row.publisher', { name: publisher })
          }}</span>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <ConformanceChip :summary="rowConformance(row)" :data-testid="`${base}.conformance`" />
          <CommonButton
            v-if="can.update"
            size="sm"
            :data-testid="`${base}.update`"
            @click="actions.update(row, can.update)"
            >{{ t('plugins.row.update', { version: can.update }) }}</CommonButton
          >
        </div>
      </div>
      <p v-if="status" class="text-danger text-sm" :data-testid="`${base}.status`">{{ status }}</p>
      <p v-if="notInstallable" class="text-text-2 text-sm" :data-testid="`${base}.notInstallable`">
        {{ t('plugins.row.notInstallable', { message: notInstallable }) }}
      </p>
      <div class="flex flex-wrap gap-2">
        <CommonButton
          v-if="can.install"
          size="sm"
          :data-testid="`${base}.install`"
          @click="actions.install(row, can.install)"
          >{{ t('plugins.row.install') }}</CommonButton
        >
        <CommonButton
          v-if="can.rollback"
          size="sm"
          variant="outline"
          :data-testid="`${base}.rollback`"
          @click="actions.rollback(row, can.rollback)"
          >{{ t('plugins.row.rollback', { version: can.rollback }) }}</CommonButton
        >
        <CommonButton
          v-if="can.uninstall"
          size="sm"
          variant="outline"
          :data-testid="`${base}.uninstall`"
          @click="actions.uninstall(row)"
          >{{ t('plugins.row.uninstall') }}</CommonButton
        >
        <CommonButton
          size="sm"
          variant="ghost"
          :aria-expanded="open"
          :data-testid="`${base}.details`"
          @click="open = !open"
          >{{ open ? t('plugins.row.hideDetails') : t('plugins.row.details') }}</CommonButton
        >
      </div>
      <DriverDetails v-if="open" :row="row" />
    </CommonCard>
  </li>
</template>
