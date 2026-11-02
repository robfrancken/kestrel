import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { h } from 'vue';

import {
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
} from '../dropdown-menu';
import { CommonConfigProvider } from '.';

// WP 5.22 §3.7: reka-ui's parts inside take their reading direction from the provider, so menus, popovers and
// sliders mirror in a right-to-left language.

const menuIn = (dir?: 'ltr' | 'rtl') => ({
  render: () =>
    h(CommonConfigProvider, dir ? { dir } : {}, () =>
      h(CommonDropdownMenu, { defaultOpen: true }, () => [
        h(CommonDropdownMenuTrigger, null, () => 'Actions'),
        h(CommonDropdownMenuContent, { 'data-testid': 'content' }, () =>
          h(CommonDropdownMenuItem, null, () => 'Open'),
        ),
      ]),
    ),
});

const content = () => document.querySelector<HTMLElement>('[data-testid="content"]');

describe('CommonConfigProvider', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('a CommonDropdownMenu inside CommonConfigProvider dir="rtl" renders its content with dir="rtl"', async () => {
    mount(menuIn('rtl'), { attachTo: document.body });
    await flushPromises();
    expect(content()?.getAttribute('dir')).toBe('rtl');
  });

  it('left to right without a dir', async () => {
    mount(menuIn(), { attachTo: document.body });
    await flushPromises();
    expect(content()?.getAttribute('dir')).toBe('ltr');
  });
});
