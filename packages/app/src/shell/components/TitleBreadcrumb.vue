<script setup lang="ts">
import { brand } from '@suite/brand';
import {
  CommonBreadcrumb,
  CommonBreadcrumbItem,
  CommonBreadcrumbList,
  CommonBreadcrumbSeparator,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { Slash } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { appletLabel } from '../applet-label';
import { DATABASE_APPLET } from '../stores/workspace';
import { titleIsName, titleOf } from '../tabs/title';
import { useShellInternal } from '../use-shell';

// The title bar's breadcrumb (design-language design §3 item 1): the applet, the active connection, the active tab; on
// Home, just the product's name; on a page, its name. Segments truncate in a narrow window before anything else does;
// the tooltip shows the whole path.
const shell = useShellInternal();
const { t } = useI18n();

interface Crumb {
  key: 'home' | 'page' | 'applet' | 'connection' | 'tab';
  text: string;
  class: string;
  /** A name (the product's, an applet's, a connection's, an object's): never translated (WP 5.22). */
  name?: boolean;
}

const CURRENT = 'text-accent-strong font-semibold';
const crumbs = computed((): Crumb[] => {
  const page = shell.workspace.page && shell.registry.pages.get(shell.workspace.page.id);
  if (page) return [{ key: 'page', text: t(page.title), class: CURRENT }];
  if (shell.workspace.home) return [{ key: 'home', text: brand.name, class: CURRENT, name: true }];
  const id = shell.workspace.activeApplet;
  const applet = shell.registry.applets.find((a) => a.id === id);
  const label = applet ? appletLabel(applet, t) : null;
  const list: Crumb[] = [
    { key: 'applet', text: label?.name ?? '', class: CURRENT, name: label?.isName ?? false },
  ];
  const connection = id === DATABASE_APPLET ? shell.connections.active : null;
  if (connection) list.push({ key: 'connection', text: connection.name, class: 'text-text-2', name: true });
  const tab = shell.workspace.activeTab;
  if (tab)
    list.push({
      key: 'tab',
      text: titleOf(shell.registry, tab),
      class: 'text-text',
      name: titleIsName(shell.registry, tab),
    });
  return list.filter((crumb) => crumb.text !== '');
});
const path = computed(() => crumbs.value.map((crumb) => crumb.text).join(' / '));
</script>

<template>
  <CommonTooltip>
    <CommonTooltipTrigger as-child>
      <CommonBreadcrumb
        class="flex min-w-0 flex-[1_1_0] justify-center"
        :aria-label="t('shell.titlebar.location')"
        data-testid="shell.titlebar.breadcrumb"
      >
        <!-- No drag over the crumbs themselves, so the tooltip opens in the macOS app; the space around them drags. -->
        <CommonBreadcrumbList
          class="text-text-3 text-data min-w-0 flex-nowrap gap-2 sm:gap-2"
          style="-webkit-app-region: no-drag"
        >
          <template v-for="(crumb, index) in crumbs" :key="crumb.key">
            <CommonBreadcrumbSeparator v-if="index > 0" class="[&>svg]:size-3">
              <Slash />
            </CommonBreadcrumbSeparator>
            <CommonBreadcrumbItem class="min-w-0" :data-testid="`shell.titlebar.crumb.${crumb.key}`">
              <span class="truncate" :class="crumb.class" :translate="crumb.name ? 'no' : undefined">{{
                crumb.text
              }}</span>
            </CommonBreadcrumbItem>
          </template>
        </CommonBreadcrumbList>
      </CommonBreadcrumb>
    </CommonTooltipTrigger>
    <CommonTooltipContent>{{ path }}</CommonTooltipContent>
  </CommonTooltip>
</template>
