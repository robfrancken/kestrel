import type { InjectionKey, Ref } from 'vue';

/**
 * How a tab list draws its tabs: on a hairline with the current one underlined (the default), or segmented, a grey
 * track with the current tab raised in white (UI design pass §1b: the tabs on an object's page).
 */
export type TabsVariant = 'line' | 'segmented';

/** CommonTabsList provides its variant; each CommonTabsTrigger in it draws to match. */
export const TABS_VARIANT: InjectionKey<Readonly<Ref<TabsVariant>>> = Symbol('CommonTabsVariant');
