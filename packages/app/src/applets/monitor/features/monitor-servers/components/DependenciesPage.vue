<script setup lang="ts">
import { Slash } from '@lucide/vue';
import { appletName } from '@suite/brand';
import type { MonitorInventoryItem } from '@suite/contracts';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonInput,
  CommonListCard,
  CommonPageHeader,
} from '@suite/ui-kit';
import { computed, onUnmounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import type { TabOf } from '#app/shell/types';
import { useShell } from '#app/shell/use-shell';
import type { DependenciesPagePayload } from '../feature';
import { useMonitorSecurityStore } from '../stores/security';
import EolCard from './EolCard.vue';
import OptInCard from './OptInCard.vue';
import ScanLine from './ScanLine.vue';
import VulnList from './VulnList.vue';
import VulnSheet from './VulnSheet.vue';

// A Project's dependencies (monitor applet design §4.6, MON-21; monitor.openDependencies): what its lockfiles install,
// scanned on this computer through the projects service. The scan's state with Scan now; the opt-in card while
// vulnerability data is off; the findings, each opening its sheet; the Project's runtimes and their end of life; and
// every package found, searchable, each with whether it was checked, how many findings it has, or that it is private
// and never sent.
const props = defineProps<{ tab: TabOf<DependenciesPagePayload> }>();
const { t } = useI18n();
const ctx = useShell();
const store = useMonitorSecurityStore();

const projectId = computed(() => props.tab.payload.projectId);
const projectName = shallowRef('');
const items = shallowRef<MonitorInventoryItem[]>([]);
const nextCursor = shallowRef<string | null>(null);
const query = shallowRef('');
const openFinding = shallowRef<string | null>(null);

async function loadInventory(more = false): Promise<void> {
  const id = projectId.value;
  const text = query.value.trim();
  const page = await ctx.core.monitor.inventory
    .list({
      projectId: id,
      ...(text === '' ? {} : { query: text }),
      ...(more && nextCursor.value ? { cursor: nextCursor.value } : {}),
    })
    .catch(() => ({ items: [], nextCursor: null }));
  if (id !== projectId.value) return;
  items.value = more ? [...items.value, ...page.items] : page.items;
  nextCursor.value = page.nextCursor;
}

watch(
  projectId,
  (id) => {
    void store.open({ projectId: id });
    void loadInventory();
    void ctx.core.projects
      .get({ projectId: id })
      .then((project) => (projectName.value = project.name))
      .catch(() => undefined);
  },
  { immediate: true },
);
watch(query, () => void loadInventory());
// A scan that ends, or a data setting turned on or off, changes what was checked.
watch([() => store.scan?.state, () => store.vulnerabilityData], () => void loadInventory());
onUnmounted(() => store.close());

const overview = (): void => void ctx.commands.execute('monitor.openOverview').catch(() => undefined);
function check(item: MonitorInventoryItem): { text: string; tone: 'warning' | 'neutral' | 'success' } {
  if (item.check !== 'checked') return { text: t(`monitor.inventory.check.${item.check}`), tone: 'neutral' };
  return item.findings > 0
    ? { text: t('monitor.inventory.findings', { count: item.findings }, item.findings), tone: 'warning' }
    : { text: t('monitor.inventory.check.checked'), tone: 'success' };
}
const fileOf = (item: MonitorInventoryItem): string =>
  item.location.kind === 'os' ? '' : item.location.file;
const devOf = (item: MonitorInventoryItem): boolean => item.location.kind !== 'os' && item.location.dev;
</script>

<template>
  <div class="@container min-h-0 flex-1 overflow-auto" data-testid="monitor.dependencies">
    <div class="mx-auto flex max-w-[1000px] flex-col gap-4 px-6 pt-7 pb-12 @2xl:px-10">
      <CommonPageHeader
        :title="t('monitor.dependencies.title')"
        :menu-label="t('monitor.dependencies.title')"
        data-testid="monitor.dependencies.header"
      >
        <template #breadcrumb>
          <nav :aria-label="t('monitor.server.path')" class="flex items-center gap-1.5">
            <button
              type="button"
              class="hover:text-text"
              data-testid="monitor.dependencies.back"
              @click="overview"
            >
              {{ appletName('monitor') }}
            </button>
            <Slash class="size-3" aria-hidden="true" />
            <span translate="no">{{ projectName }}</span>
          </nav>
        </template>
        <template #status>
          <p class="text-text-2 m-0 text-sm">
            {{ t('monitor.dependencies.line', { project: projectName }) }}
          </p>
        </template>
      </CommonPageHeader>

      <ScanLine />
      <OptInCard v-if="!store.vulnerabilityData" />
      <VulnList v-else :findings="store.findings" @open="(id) => (openFinding = id)" />
      <EolCard :eol="store.eol" />

      <CommonListCard
        :title="t('monitor.inventory.title')"
        :count="items.length"
        data-testid="monitor.inventory"
      >
        <template #action>
          <CommonInput
            v-model="query"
            type="search"
            class="h-8 w-56"
            :aria-label="t('monitor.inventory.search')"
            :placeholder="t('monitor.inventory.search')"
            data-testid="monitor.inventory.search"
          />
        </template>
        <p
          v-if="items.length === 0"
          class="text-text-2 m-0 px-3 py-2.5 text-sm"
          data-testid="monitor.inventory.empty"
        >
          {{ t('monitor.inventory.empty') }}
        </p>
        <ul v-else role="list" class="m-0 flex list-none flex-col p-0">
          <li
            v-for="(item, n) in items"
            :key="`${item.package.ecosystem}:${item.package.name}:${fileOf(item)}`"
            class="border-line-faint flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-2 text-sm first:border-t-0"
            :data-testid="`monitor.inventory.row.${n}`"
          >
            <span class="text-text min-w-40 flex-1 font-mono" translate="no">{{ item.package.name }}</span>
            <CommonChip mono translate="no">{{ item.package.version }}</CommonChip>
            <CommonChip v-if="fileOf(item)" mono translate="no">{{ fileOf(item) }}</CommonChip>
            <CommonChip v-if="devOf(item)">{{ t('monitor.vulns.dev') }}</CommonChip>
            <CommonBadge :tone="check(item).tone" :data-testid="`monitor.inventory.row.${n}.check`">{{
              check(item).text
            }}</CommonBadge>
          </li>
        </ul>
        <CommonButton
          v-if="nextCursor"
          variant="ghost"
          size="sm"
          class="mx-3 mt-2"
          data-testid="monitor.inventory.more"
          @click="loadInventory(true)"
          >{{ t('monitor.inventory.more') }}</CommonButton
        >
      </CommonListCard>
    </div>
    <VulnSheet
      v-model:finding-id="openFinding"
      :findings="store.findings"
      :server="null"
      @changed="store.refresh()"
    />
  </div>
</template>
