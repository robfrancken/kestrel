<script setup lang="ts">
import { Plus } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonNotice, CommonPageHeader } from '@suite/ui-kit';
import { computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useSitesStore } from '../stores/sites';
import { useSitesTodayStore } from '../stores/sites-today';
import { useManagerUiStore } from '../stores/ui';
import SiteCard from './SiteCard.vue';

// The list of sites under No project (UI design pass principle 3, board OutSites v2): "Sites", where they are and how
// many, with Add a site; a grid of site cards, each opening its site; and, while idle sites are suspended, one grey
// line saying so. Each site's requests today are read when the list shows.
const { t } = useI18n();
const store = useSitesStore();
const ui = useManagerUiStore();
const today = useSitesTodayStore();
const settings = useSettingsStore();
const idleMinutes = computed(() => settings.settings['sites.idleMinutes']);

watch(
  () => store.shown.map((site) => site.id).join(),
  () =>
    void today.load(
      store.shown.map((site) => site.id),
      new Date(),
    ),
  { immediate: true },
);
</script>

<template>
  <div class="bg-surface-1 dark:bg-surface-2 min-h-0 flex-1 overflow-auto" data-testid="sites.list">
    <div class="mx-auto flex max-w-[980px] flex-col gap-5 px-8 pt-7 pb-10">
      <CommonPageHeader
        :title="t('sites.list.title')"
        :menu-label="t('sites.sidebar.more')"
        data-testid="sites.list.header"
      >
        <template #status>
          <div class="mt-1 flex flex-wrap items-center gap-2">
            <CommonBadge tone="neutral" :dot="false">{{ t('sites.list.noProject') }}</CommonBadge>
            <CommonBadge tone="neutral" :dot="false" data-testid="sites.list.count">{{
              t('sites.list.count', store.shown.length)
            }}</CommonBadge>
          </div>
        </template>
        <template #actions>
          <CommonButton data-testid="sites.list.add" @click="ui.openAdd()">
            <Plus aria-hidden="true" />{{ t('sites.add.title') }}
          </CommonButton>
        </template>
      </CommonPageHeader>
      <ul role="list" class="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-4 p-0">
        <SiteCard
          v-for="site in store.shown"
          :key="site.id"
          :site="site"
          :requests="today.bySite.get(site.id) ?? null"
        />
      </ul>
      <CommonNotice v-if="idleMinutes > 0" data-testid="sites.list.idle">{{
        t('sites.list.idle', { n: idleMinutes })
      }}</CommonNotice>
    </div>
  </div>
</template>
