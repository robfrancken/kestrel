<script setup lang="ts">
import type { SyncItem, SyncSide } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';

// Sync's review list (WP 5.20 plan §3.9): each conflict (Use the other version, Keep this computer's version) and each hold (Apply, Keep
// this computer's) with its reasons and field changes; holds that delete most of a kind together (Apply all, Keep
// all). Names and values come from the sync folder and show as text only.

const props = defineProps<{ items: readonly SyncItem[] }>();
const emit = defineEmits<{ resolve: [itemIds: string[], keep: 'local' | 'remote'] }>();
const { t } = useI18n();

const bulk = computed(() => props.items.filter((item) => item.reasons.includes('bulkDelete')));
const single = computed(() => props.items.filter((item) => !item.reasons.includes('bulkDelete')));

const side = (value: SyncSide | null): string =>
  value === null
    ? t('sync.review.none')
    : `${t('sync.review.fromOther', { machine: value.machine, at: formatDateTime(value.modifiedAt) })}${
        value.deleted ? ` (${t('sync.review.deleted')})` : ''
      }`;
</script>

<template>
  <section class="flex flex-col gap-3" data-testid="sync.review">
    <h4 class="text-text text-sm font-medium">{{ t('sync.review.heading') }}</h4>
    <p v-if="items.length === 0" class="text-text-2 text-sm" data-testid="sync.review.empty">
      {{ t('sync.review.empty') }}
    </p>

    <div
      v-if="bulk.length > 0"
      class="border-line flex flex-wrap items-center gap-2 rounded-md border p-3"
      data-testid="sync.review.bulk"
    >
      <span class="flex-1 text-sm">{{ t('sync.review.bulk', { count: bulk.length }) }}</span>
      <CommonButton
        size="sm"
        data-testid="sync.review.applyAll"
        @click="
          emit(
            'resolve',
            bulk.map((item) => item.id),
            'remote',
          )
        "
        >{{ t('sync.review.applyAll') }}</CommonButton
      >
      <CommonButton
        size="sm"
        variant="outline"
        data-testid="sync.review.keepAll"
        @click="
          emit(
            'resolve',
            bulk.map((item) => item.id),
            'local',
          )
        "
        >{{ t('sync.review.keepAll') }}</CommonButton
      >
    </div>

    <article
      v-for="item in single"
      :key="item.id"
      class="border-line flex flex-col gap-2 rounded-md border p-3"
      :data-testid="`sync.item.${item.id}.row`"
    >
      <header class="flex flex-wrap items-baseline gap-x-2">
        <span class="text-text-2 text-xs">{{ t(`sync.review.kind.${item.entity.kind}`) }}</span>
        <span class="text-sm font-medium" translate="no">{{ item.entity.name }}</span>
        <span class="text-text-2 text-xs">{{
          item.type === 'conflict' ? t('sync.review.conflict') : t('sync.review.held')
        }}</span>
      </header>
      <ul v-if="item.reasons.length > 0" class="text-sm">
        <li v-for="reason in item.reasons" :key="reason">{{ t(`sync.review.reason.${reason}`) }}</li>
      </ul>
      <p class="text-text-2 text-xs">{{ side(item.remote) }}</p>
      <table v-if="item.changes.length > 0" class="text-xs">
        <thead>
          <tr class="text-text-2 text-start">
            <th class="pe-3 font-normal">{{ t('sync.review.field') }}</th>
            <th class="pe-3 font-normal">{{ t('sync.review.local') }}</th>
            <th class="font-normal">{{ t('sync.review.remote') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="change in item.changes" :key="change.field" class="align-top">
            <td class="pe-3 font-mono" translate="no">{{ change.field }}</td>
            <td class="pe-3 font-mono break-all whitespace-pre-wrap" translate="no">
              {{ change.local ?? t('sync.review.none') }}
            </td>
            <td class="font-mono break-all whitespace-pre-wrap" translate="no">
              {{ change.remote ?? t('sync.review.none') }}
            </td>
          </tr>
        </tbody>
      </table>
      <div class="flex flex-wrap gap-2">
        <template v-if="item.type === 'conflict'">
          <CommonButton
            size="sm"
            :data-testid="`sync.item.${item.id}.useOther`"
            @click="emit('resolve', [item.id], 'remote')"
            >{{ t('sync.review.useOther') }}</CommonButton
          >
          <CommonButton
            size="sm"
            variant="outline"
            :data-testid="`sync.item.${item.id}.dismiss`"
            @click="emit('resolve', [item.id], 'local')"
            >{{ t('sync.review.dismiss') }}</CommonButton
          >
          <p class="text-text-2 w-full text-xs">{{ t('sync.review.dismissHint') }}</p>
        </template>
        <template v-else>
          <CommonButton
            size="sm"
            :data-testid="`sync.item.${item.id}.apply`"
            @click="emit('resolve', [item.id], 'remote')"
            >{{ t('sync.review.apply') }}</CommonButton
          >
          <CommonButton
            size="sm"
            variant="outline"
            :data-testid="`sync.item.${item.id}.keep`"
            @click="emit('resolve', [item.id], 'local')"
            >{{ t('sync.review.keep') }}</CommonButton
          >
        </template>
      </div>
    </article>
  </section>
</template>
