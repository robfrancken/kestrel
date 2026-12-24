<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { Ellipsis, Trash2 } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonCheckbox,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
  CommonInput,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { methodClass, requestTime, statusTone } from '../composables/requests';
import { useRequestsStore, type RequestFilter } from '../stores/requests';
import RecordAppPress from './RecordAppPress.vue';
import RequestDetail from './RequestDetail.vue';
import SiteNumbers from './SiteNumbers.vue';

// A site's Requests tab (capture and snapshot design §8.4, WP 13.20e; UI design pass v2, board OutRequests): the site's
// request numbers (SiteNumbers, as on the Overview), then its recorded requests in a card, newest first, assets hidden
// by default, with the method in its colour, path with its query (whole in its tooltip), status as a badge, how long it
// took and when it started (hunt 7), and query, error and mail counts; the
// request picked, whole, in a card beside it. The mode: requests recorded (the default) or off, and the press that records the app side too. Delete all
// requests… deletes the site's records, whatever the filters show, once confirmed; the ··· menu's Export… writes the
// ones shown to a file (§8.2). The records the router dropped while busy are said, never hidden.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const ctx = useShell();
const store = useRequestsStore();
const now = useNow();
watch(
  () => props.site.id,
  (siteId) => void store.load(siteId),
  { immediate: true },
);

const mode = computed(() => store.mode);
const filter = computed(() => store.filter);
const set = (patch: Partial<RequestFilter>) => store.setFilter(patch);
// Hiding assets is the default, so only the other filters make an empty list "filtered out".
const filtered = computed(
  () => filter.value.text !== '' || filter.value.status !== 'all' || filter.value.hasErrors,
);
const clearFilters = (): void => set({ text: '', status: 'all', hasErrors: false, hideAssets: true });
/** Deletes every recorded request of the site, whatever the filters show, once the user confirms (audit item 47). */
async function clear(): Promise<void> {
  const confirmed = await ctx.dialogs.confirm({
    title: t('sites.requests.clearTitle', { name: props.site.name }),
    message: t('sites.requests.clearMessage', { name: props.site.name }),
    confirmLabel: t('sites.requests.clearConfirm'),
    destructive: true,
  });
  if (confirmed) await store.clear();
}
</script>

<template>
  <div class="@container flex min-h-0 flex-1 flex-col" data-testid="sites.requests">
    <!-- The toolbars sit on the page's whitespace, as the Logs tab's does: no rules across the panel (UI polish). -->
    <div class="flex flex-wrap items-center gap-3 px-8 py-2 text-xs">
      <template v-if="mode">
        <div class="flex items-center gap-2">
          <CommonCheckbox
            id="sites-requests-enabled"
            :model-value="mode.mode !== 'off'"
            data-testid="sites.requests.enabled"
            @update:model-value="
              (on: boolean | 'indeterminate') => store.setMode(site.id, on === true ? 'http' : 'off')
            "
          />
          <CommonLabel for="sites-requests-enabled">{{ t('sites.requests.enabled') }}</CommonLabel>
        </div>
        <span class="text-text-2" data-testid="sites.requests.mode">{{
          t(`sites.requests.modeName.${mode.mode}`)
        }}</span>
        <template v-if="mode.mode === 'full'">
          <span
            class="bg-success-soft text-success rounded-sm px-1.5"
            data-testid="sites.requests.modeFull"
            >{{ t('sites.requests.appRecorded') }}</span
          >
          <CommonButton
            size="sm"
            variant="ghost"
            data-testid="sites.requests.stopApp"
            @click="store.setMode(site.id, 'http')"
            >{{ t('sites.requests.stopApp') }}</CommonButton
          >
        </template>
        <RecordAppPress
          v-else-if="mode.appSupported && mode.mode !== 'off'"
          :site-id="site.id"
          :site-name="site.name"
        />
        <span v-else-if="!mode.appSupported" class="text-text-3" data-testid="sites.requests.unsupported">{{
          t(`sites.requests.unsupported.${mode.reason ?? 'notRunHere'}`)
        }}</span>
      </template>
      <CommonButton
        size="sm"
        variant="ghost"
        class="ml-auto"
        data-testid="sites.requests.clear"
        @click="clear"
      >
        <Trash2 class="size-3.5" aria-hidden="true" />
        {{ t('sites.requests.clear') }}
      </CommonButton>
      <CommonDropdownMenu>
        <CommonDropdownMenuTrigger as-child>
          <CommonButton
            size="icon-sm"
            variant="ghost"
            :aria-label="t('sites.requests.menu')"
            :title="t('sites.requests.menu')"
            data-testid="sites.requests.menu"
          >
            <Ellipsis class="size-3.5" aria-hidden="true" />
          </CommonButton>
        </CommonDropdownMenuTrigger>
        <CommonDropdownMenuContent align="end">
          <CommonDropdownMenuItem
            :disabled="store.items.length === 0"
            data-testid="sites.requests.export"
            @select="store.exportShown()"
            >{{ t('sites.requests.export.action') }}</CommonDropdownMenuItem
          >
        </CommonDropdownMenuContent>
      </CommonDropdownMenu>
    </div>
    <div class="flex flex-wrap items-center gap-3 px-8 py-2 text-xs">
      <CommonInput
        :model-value="filter.text"
        class="h-8 w-56"
        :placeholder="t('sites.requests.filter.text')"
        :aria-label="t('sites.requests.filter.text')"
        maxlength="256"
        data-testid="sites.requests.filter.text"
        @update:model-value="(value: string | number) => set({ text: String(value) })"
      />
      <CommonNativeSelect
        :model-value="filter.status"
        class="h-8 w-36"
        :aria-label="t('sites.requests.filter.status')"
        data-testid="sites.requests.filter.status"
        @change="set({ status: ($event.target as HTMLSelectElement).value as RequestFilter['status'] })"
      >
        <CommonNativeSelectOption v-for="each in ['all', 'ok', 'error']" :key="each" :value="each">{{
          t(`sites.requests.filter.statusOption.${each}`)
        }}</CommonNativeSelectOption>
      </CommonNativeSelect>
      <div class="flex items-center gap-2">
        <CommonCheckbox
          id="sites-requests-errors"
          :model-value="filter.hasErrors"
          data-testid="sites.requests.filter.errors"
          @update:model-value="(on: boolean | 'indeterminate') => set({ hasErrors: on === true })"
        />
        <CommonLabel for="sites-requests-errors">{{ t('sites.requests.filter.errors') }}</CommonLabel>
      </div>
      <div class="flex items-center gap-2">
        <CommonCheckbox
          id="sites-requests-assets"
          :model-value="!filter.hideAssets"
          data-testid="sites.requests.filter.assets"
          @update:model-value="(on: boolean | 'indeterminate') => set({ hideAssets: on !== true })"
        />
        <CommonLabel for="sites-requests-assets">{{ t('sites.requests.filter.assets') }}</CommonLabel>
      </div>
    </div>
    <p
      v-if="store.dropped > 0"
      class="text-warning px-8 pt-2 text-xs"
      role="status"
      data-testid="sites.requests.dropped"
    >
      {{ t('sites.requests.dropped', { n: store.dropped }, store.dropped) }}
    </p>
    <SiteNumbers :site="site" class="shrink-0 px-8 pt-3" />
    <!-- Side by side only where the detail keeps its width; else the detail goes under the list (hunt 7 S3). -->
    <div class="flex min-h-0 flex-1 flex-col gap-3 px-8 py-4 @5xl:flex-row">
      <CommonCard
        class="min-h-0 gap-0 overflow-auto p-1.5 @5xl:max-h-none @5xl:w-[26rem] @5xl:flex-none"
        :class="store.detail ? 'max-h-56 shrink-0' : 'flex-1'"
      >
        <ul data-testid="sites.requests.list">
          <li
            v-if="store.loaded && store.items.length === 0 && filtered"
            data-testid="sites.requests.noMatch"
          >
            <EmptyState :title="t('sites.requests.noMatch')" :clear="clearFilters" />
          </li>
          <li v-else-if="store.loaded && store.items.length === 0" data-testid="sites.requests.empty">
            <EmptyState
              :title="t('sites.requests.empty')"
              :action="{ label: t('sites.command.openInBrowser'), commandId: 'sites.openInBrowser' }"
            />
          </li>
          <li v-for="item in store.items" :key="item.requestId">
            <button
              type="button"
              class="focus-visible:ring-ring hover:bg-surface-3 grid w-full grid-cols-[3.25rem_minmax(0,1fr)_auto_auto_auto] items-center gap-x-3 rounded-[10px] px-3 py-2 text-left text-sm outline-none focus-visible:ring-2"
              :class="store.detail?.requestId === item.requestId ? 'bg-accent-soft' : ''"
              :aria-current="store.detail?.requestId === item.requestId ? 'true' : undefined"
              :data-testid="`sites.requests.row.${item.requestId}`"
              :data-path="item.path"
              @click="store.select(item.requestId)"
            >
              <span class="font-mono text-xs font-semibold" :class="methodClass(item.method)">{{
                item.method
              }}</span>
              <span class="min-w-0 truncate font-mono text-[13px]" :title="item.path">{{ item.path }}</span>
              <CommonBadge :tone="statusTone(item.status)" :dot="false">{{
                item.status ?? t('sites.requests.noStatus')
              }}</CommonBadge>
              <span class="text-text-3 w-14 text-right text-xs tabular-nums">{{
                item.ms === null ? '' : t('sites.requests.ms', { ms: Math.round(item.ms) })
              }}</span>
              <time
                :datetime="item.startedAt"
                class="text-text-3 text-right text-xs whitespace-nowrap tabular-nums"
                >{{ requestTime(item.startedAt, now) }}</time
              >
              <span
                v-if="item.app || item.counts.errors > 0 || item.counts.mail > 0 || item.via === 'share'"
                class="text-text-3 col-span-4 col-start-2 flex flex-wrap gap-2 text-xs"
              >
                <span v-if="item.app">{{
                  t('sites.requests.queryCount', { n: item.counts.queries }, item.counts.queries)
                }}</span>
                <span v-if="item.counts.errors > 0" class="text-danger">{{
                  t('sites.requests.errorCount', { n: item.counts.errors }, item.counts.errors)
                }}</span>
                <span v-if="item.counts.mail > 0">{{
                  t('sites.requests.mailCount', { n: item.counts.mail }, item.counts.mail)
                }}</span>
                <span v-if="item.via === 'share'">{{ t('sites.requests.viaShare') }}</span>
              </span>
            </button>
          </li>
          <li v-if="store.next !== null" class="p-2">
            <CommonButton
              size="sm"
              variant="ghost"
              class="w-full"
              data-testid="sites.requests.more"
              @click="store.more()"
              >{{ t('sites.requests.more') }}</CommonButton
            >
          </li>
        </ul>
      </CommonCard>
      <CommonCard v-if="store.detail" class="flex min-h-96 min-w-0 flex-1 flex-col gap-0 p-0 @5xl:min-h-0">
        <RequestDetail :key="store.detail.requestId" :request="store.detail" :site="site" />
      </CommonCard>
      <p v-else class="text-text-3 p-4 text-xs">{{ t('sites.requests.pick') }}</p>
    </div>
  </div>
</template>
