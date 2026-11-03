<script setup lang="ts">
import { CommonButton, CommonInput, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from '@lucide/vue';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatCount } from '../composables/format';
import type { TableTabController } from '../stores/table-tabs';

// Page controls (WP 2.2 item 2): first, previous, next, last, jump to a page, and the page size.
const props = defineProps<{ controller: TableTabController }>();
const { t } = useI18n();

const SIZES = [100, 500, 1000, 5000, 10_000];
const sizes = computed(() => [...new Set([...SIZES, props.controller.pageSize.value])].sort((a, b) => a - b));
const page = computed(() => props.controller.page.value);
const pages = computed(() => props.controller.pageCount.value);
const busy = computed(() => props.controller.loading.value);
// UI clarity: why First/Previous and Next/Last are disabled, or null when they aren't.
const backBlocked = computed(() =>
  busy.value ? t('tableBrowser.pager.loading') : page.value === 0 ? t('tableBrowser.pager.atFirst') : null,
);
const forwardBlocked = computed(() =>
  busy.value
    ? t('tableBrowser.pager.loading')
    : props.controller.hasNext.value
      ? null
      : t('tableBrowser.pager.atLast'),
);
const jump = shallowRef(String(page.value + 1));
watch(page, (value) => (jump.value = String(value + 1)));

function go(): void {
  const target = Number.parseInt(jump.value, 10);
  if (!Number.isFinite(target) || target < 1) return;
  const last = pages.value ?? target;
  void props.controller.setPage(Math.min(target, last) - 1);
}

function onSize(event: Event): void {
  const size = Number((event.target as HTMLSelectElement).value);
  if (Number.isFinite(size) && size > 0) void props.controller.setPageSize(size);
}
</script>

<template>
  <nav
    class="flex shrink-0 items-center gap-1"
    :aria-label="t('tableBrowser.pager.label')"
    data-testid="tableBrowser.pager"
  >
    <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
    <span
      class="inline-flex"
      :title="backBlocked ?? undefined"
      :tabindex="backBlocked ? 0 : undefined"
      data-testid="tableBrowser.pager.first.reason"
    >
      <CommonButton
        size="icon-sm"
        variant="ghost"
        :aria-label="t('tableBrowser.pager.first')"
        :title="t('tableBrowser.pager.first')"
        :disabled="backBlocked !== null"
        data-testid="tableBrowser.pager.first"
        @click="controller.setPage(0)"
      >
        <ChevronFirst class="size-4" />
      </CommonButton>
    </span>
    <span
      class="inline-flex"
      :title="backBlocked ?? undefined"
      :tabindex="backBlocked ? 0 : undefined"
      data-testid="tableBrowser.pager.previous.reason"
    >
      <CommonButton
        size="icon-sm"
        variant="ghost"
        :aria-label="t('tableBrowser.pager.previous')"
        :title="t('tableBrowser.pager.previous')"
        :disabled="backBlocked !== null"
        data-testid="tableBrowser.pager.previous"
        @click="controller.setPage(page - 1)"
      >
        <ChevronLeft class="size-4" />
      </CommonButton>
    </span>
    <span class="px-1 whitespace-nowrap tabular-nums" data-testid="tableBrowser.pager.position">
      {{
        pages === null
          ? t('tableBrowser.pager.positionUnknown', { page: formatCount(page + 1) })
          : t('tableBrowser.pager.position', { page: formatCount(page + 1), pages: formatCount(pages) })
      }}
    </span>
    <span
      class="inline-flex"
      :title="forwardBlocked ?? undefined"
      :tabindex="forwardBlocked ? 0 : undefined"
      data-testid="tableBrowser.pager.next.reason"
    >
      <CommonButton
        size="icon-sm"
        variant="ghost"
        :aria-label="t('tableBrowser.pager.next')"
        :title="t('tableBrowser.pager.next')"
        :disabled="forwardBlocked !== null"
        data-testid="tableBrowser.pager.next"
        @click="controller.setPage(page + 1)"
      >
        <ChevronRight class="size-4" />
      </CommonButton>
    </span>
    <span
      class="inline-flex"
      :title="forwardBlocked ?? undefined"
      :tabindex="forwardBlocked ? 0 : undefined"
      data-testid="tableBrowser.pager.last.reason"
    >
      <CommonButton
        size="icon-sm"
        variant="ghost"
        :aria-label="t('tableBrowser.pager.last')"
        :title="t('tableBrowser.pager.last')"
        :disabled="forwardBlocked !== null"
        data-testid="tableBrowser.pager.last"
        @click="controller.lastPage()"
      >
        <ChevronLast class="size-4" />
      </CommonButton>
    </span>
    <CommonInput
      v-model="jump"
      type="number"
      min="1"
      class="h-[30px] w-16"
      :aria-label="t('tableBrowser.pager.jump')"
      data-testid="tableBrowser.pager.jump"
      @keydown.enter.prevent="go"
    />
    <CommonNativeSelect
      :model-value="String(controller.pageSize.value)"
      class="h-[30px] py-0 pr-8 pl-2 text-xs"
      :aria-label="t('tableBrowser.pager.size')"
      data-testid="tableBrowser.pager.size"
      @change="onSize"
    >
      <CommonNativeSelectOption v-for="size in sizes" :key="size" :value="String(size)">
        {{ formatCount(size) }}
      </CommonNativeSelectOption>
    </CommonNativeSelect>
  </nav>
</template>
