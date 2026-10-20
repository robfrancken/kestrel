import { h } from 'vue';

import { describeSubmenuLeaveGuard } from '../../../test/submenu-leave';
import CommonDropdownMenu from './CommonDropdownMenu.vue';
import CommonDropdownMenuContent from './CommonDropdownMenuContent.vue';
import CommonDropdownMenuItem from './CommonDropdownMenuItem.vue';
import CommonDropdownMenuSub from './CommonDropdownMenuSub.vue';
import CommonDropdownMenuSubContent from './CommonDropdownMenuSubContent.vue';
import CommonDropdownMenuSubTrigger from './CommonDropdownMenuSubTrigger.vue';
import CommonDropdownMenuTrigger from './CommonDropdownMenuTrigger.vue';

const Menu = {
  render: () =>
    h(CommonDropdownMenu, { defaultOpen: true }, () => [
      h(CommonDropdownMenuTrigger, null, () => 'Actions'),
      h(CommonDropdownMenuContent, null, () => [
        h(CommonDropdownMenuItem, { 'data-testid': 'open' }, () => 'Open'),
        h(CommonDropdownMenuSub, null, () => [
          h(CommonDropdownMenuSubTrigger, { 'data-testid': 'copyAs' }, () => 'Copy as'),
          h(CommonDropdownMenuSubContent, null, () =>
            h(CommonDropdownMenuItem, { 'data-testid': 'csv' }, () => 'CSV'),
          ),
        ]),
      ]),
    ]),
};

describeSubmenuLeaveGuard('CommonDropdownMenuSubTrigger', Menu);
