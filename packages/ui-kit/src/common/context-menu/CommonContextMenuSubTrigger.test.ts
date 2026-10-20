import { h } from 'vue';

import { describeSubmenuLeaveGuard } from '../../../test/submenu-leave';
import CommonContextMenu from './CommonContextMenu.vue';
import CommonContextMenuContent from './CommonContextMenuContent.vue';
import CommonContextMenuItem from './CommonContextMenuItem.vue';
import CommonContextMenuSub from './CommonContextMenuSub.vue';
import CommonContextMenuSubContent from './CommonContextMenuSubContent.vue';
import CommonContextMenuSubTrigger from './CommonContextMenuSubTrigger.vue';
import CommonContextMenuTrigger from './CommonContextMenuTrigger.vue';

const Menu = {
  render: () =>
    h(CommonContextMenu, null, () => [
      h(CommonContextMenuTrigger, { 'data-testid': 'area' }, () => 'Right-click here'),
      h(CommonContextMenuContent, null, () => [
        h(CommonContextMenuItem, { 'data-testid': 'open' }, () => 'Open'),
        h(CommonContextMenuSub, null, () => [
          h(CommonContextMenuSubTrigger, { 'data-testid': 'copyAs' }, () => 'Copy as'),
          h(CommonContextMenuSubContent, null, () =>
            h(CommonContextMenuItem, { 'data-testid': 'csv' }, () => 'CSV'),
          ),
        ]),
      ]),
    ]),
};

describeSubmenuLeaveGuard('CommonContextMenuSubTrigger', Menu, () => {
  document
    .querySelector('[data-testid="area"]')
    ?.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );
});
