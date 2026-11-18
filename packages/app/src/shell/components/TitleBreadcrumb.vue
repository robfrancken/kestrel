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
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import { appletLabel } from '../applet-label';
import { DATABASE_APPLET } from '../stores/workspace';
import { titleIsName, titleOf } from '../tabs/title';
import { useShellInternal } from '../use-shell';

// The title bar's breadcrumb (design-language design §3 item 1; board PatTitleBar): the applet, the active connection,
// the active tab; on Home, just the product's name; on a page, its name and the part of it on screen. The last part is
// where you are, in the text colour; the parts before it are grey. Segments truncate in a narrow window before anything
// else does; the tooltip shows the whole path. v2 (board PatTitleBar): it starts at the left, the applet's crumb leads
// with the applet's icon, and the last part is semibold.
const shell = useShellInternal();
const { t } = useI18n();

interface Crumb {
  key: 'home' | 'page' | 'section' | 'applet' | 'connection' | 'tab';
  text: string;
  /** A name (the product's, an applet's, a connection's, an object's): never translated (WP 5.22). */
  name?: boolean;
  /** The applet's icon, before its name. */
  icon?: Component;
}

const crumbs = computed((): Crumb[] => {
  const open = shell.workspace.page;
  const page = open && shell.registry.pages.get(open.id);
  if (page) {
    const list: Crumb[] = [{ key: 'page', text: t(page.title) }];
    if (open.section) list.push({ key: 'section', text: open.section });
    return list;
  }
  if (shell.workspace.home) return [{ key: 'home', text: brand.name, name: true }];
  const id = shell.workspace.activeApplet;
  const applet = shell.registry.applets.find((a) => a.id === id);
  const label = applet ? appletLabel(applet, t) : null;
  const list: Crumb[] = [
    {
      key: 'applet',
      text: label?.name ?? '',
      name: label?.isName ?? false,
      ...(applet ? { icon: applet.icon } : {}),
    },
  ];
  const connection = id === DATABASE_APPLET ? shell.connections.active : null;
  if (connection) list.push({ key: 'connection', text: connection.name, name: true });
  const tab = shell.workspace.activeTab;
  // An applet with tabs of its own names the one on screen (`workspace.setAppletTab`).
  const own = shell.workspace.appletTabs[id];
  if (tab)
    list.push({ key: 'tab', text: titleOf(shell.registry, tab), name: titleIsName(shell.registry, tab) });
  else if (own) list.push({ key: 'tab', text: own.text, name: own.name });
  return list.filter((crumb) => crumb.text !== '');
});
const path = computed(() => crumbs.value.map((crumb) => crumb.text).join(' / '));
</script>

<template>
  <CommonTooltip>
    <CommonTooltipTrigger as-child>
      <CommonBreadcrumb
        class="flex min-w-0 justify-start"
        :aria-label="t('shell.titlebar.location')"
        data-testid="shell.titlebar.breadcrumb"
      >
        <!-- No drag over the crumbs themselves, so the tooltip opens in the macOS app; the space around them drags. -->
        <CommonBreadcrumbList
          class="text-text-3 text-data min-w-0 flex-nowrap gap-2 sm:gap-2"
          style="-webkit-app-region: no-drag"
        >
          <template v-for="(crumb, index) in crumbs" :key="crumb.key">
            <CommonBreadcrumbSeparator v-if="index > 0" class="text-text-3/50 [&>svg]:size-3">
              <Slash />
            </CommonBreadcrumbSeparator>
            <!-- The applet's name stays whole; a long connection or tab crumb truncates first (UI hunt 4). -->
            <CommonBreadcrumbItem
              class="gap-1.5"
              :class="crumb.key === 'applet' ? 'shrink-0' : 'min-w-0'"
              :data-testid="`shell.titlebar.crumb.${crumb.key}`"
            >
              <component
                :is="crumb.icon"
                v-if="crumb.icon"
                class="text-text-3 size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span
                class="truncate"
                :class="index === crumbs.length - 1 ? 'text-text font-semibold' : 'text-text-3'"
                :aria-current="index === crumbs.length - 1 ? 'page' : undefined"
                :translate="crumb.name ? 'no' : undefined"
                >{{ crumb.text }}</span
              >
            </CommonBreadcrumbItem>
          </template>
        </CommonBreadcrumbList>
      </CommonBreadcrumb>
    </CommonTooltipTrigger>
    <CommonTooltipContent>{{ path }}</CommonTooltipContent>
  </CommonTooltip>
</template>
