import { h } from 'vue';

import { describeSubmenuLeaveGuard } from '../../../test/submenu-leave';
import CommonMenubar from './CommonMenubar.vue';
import CommonMenubarContent from './CommonMenubarContent.vue';
import CommonMenubarItem from './CommonMenubarItem.vue';
import CommonMenubarMenu from './CommonMenubarMenu.vue';
import CommonMenubarSub from './CommonMenubarSub.vue';
import CommonMenubarSubContent from './CommonMenubarSubContent.vue';
import CommonMenubarSubTrigger from './CommonMenubarSubTrigger.vue';
import CommonMenubarTrigger from './CommonMenubarTrigger.vue';

const Menu = {
  render: () =>
    h(CommonMenubar, { defaultValue: 'file' }, () =>
      h(CommonMenubarMenu, { value: 'file' }, () => [
        h(CommonMenubarTrigger, null, () => 'File'),
        h(CommonMenubarContent, null, () => [
          h(CommonMenubarItem, { 'data-testid': 'open' }, () => 'Open'),
          h(CommonMenubarSub, null, () => [
            h(CommonMenubarSubTrigger, { 'data-testid': 'copyAs' }, () => 'Copy as'),
            h(CommonMenubarSubContent, null, () =>
              h(CommonMenubarItem, { 'data-testid': 'csv' }, () => 'CSV'),
            ),
          ]),
        ]),
      ]),
    ),
};

describeSubmenuLeaveGuard('CommonMenubarSubTrigger', Menu);
