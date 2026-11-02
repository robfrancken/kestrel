import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonDialog, CommonDialogContent, CommonDialogScrollContent, CommonDialogTitle } from '../dialog';
import {
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
} from '../dropdown-menu';
import { CommonSheet, CommonSheetContent, CommonSheetTitle } from '../sheet';
import { CommonConfigProvider, useCommonLabels } from '.';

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

// WP 5.22: ui-kit has no locale files, so the app gives its parts their words, window-wide; English until it does.
describe('useCommonLabels', () => {
  const labels = useCommonLabels();
  const english = labels.value;
  afterEach(() => {
    labels.value = english;
    document.body.innerHTML = '';
  });

  const closeLabels = () => [...document.querySelectorAll('.sr-only')].map((el) => el.textContent?.trim());

  it.each([
    ['CommonDialogContent', CommonDialog, CommonDialogContent, CommonDialogTitle],
    ['CommonDialogScrollContent', CommonDialog, CommonDialogScrollContent, CommonDialogTitle],
    ['CommonSheetContent', CommonSheet, CommonSheetContent, CommonSheetTitle],
  ])(
    '%s names its close button with labels.close, and follows a change',
    async (_name, Root, Content, Title) => {
      mount(
        {
          render: () => h(Root, { open: true }, () => h(Content, null, () => h(Title, null, () => 'Title'))),
        },
        { attachTo: document.body },
      );
      await flushPromises();
      expect(closeLabels()).toContain('Close');
      labels.value = { close: 'Schließen' };
      await flushPromises();
      expect(closeLabels()).toContain('Schließen');
    },
  );
});
