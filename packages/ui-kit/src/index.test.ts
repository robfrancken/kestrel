import { describe, expect, it } from 'vitest';

import * as uiKit from './index';

describe('@suite/ui-kit entry', () => {
  it('exports wrappers, prefixed helpers and cn(), and never a bare shadcn part', () => {
    expect(uiKit.CommonButton).toBeDefined();
    expect(uiKit.CommonDialogContent).toBeDefined();
    expect(uiKit.CommonSonner).toBeDefined();
    for (const name of [
      'CommonPageHeader',
      'CommonNotice',
      'CommonMoreFold',
      'CommonRadioCard',
      'CommonRadioCardGroup',
      'CommonSettingRow',
      'CommonStatusLine',
      'CommonEmptyState',
      'CommonLoadingRows',
      'CommonActionPill',
      'CommonChip',
      'CommonIconTile',
      'CommonListCard',
      'CommonListRow',
      'CommonProgressRing',
      'CommonSegmented',
      'CommonSparkline',
      'CommonStatTile',
      'CommonTypeToConfirm',
    ] as const)
      expect(uiKit[name], name).toBeDefined();
    expect(typeof uiKit.commonButtonVariants).toBe('function');
    expect(typeof uiKit.useCommonSidebar).toBe('function');
    // One accent for the whole app, no colour per applet (UI design pass, principle 8).
    expect('commonAppletAccent' in uiKit).toBe(false);
    expect(uiKit.cn('px-2', 'px-4')).toBe('px-4');
    const names = Object.keys(uiKit).filter((name) => name !== 'cn');
    const bare = names.filter((name) => !/^(Common|common|useCommon|COMMON_)/.test(name));
    expect(bare).toEqual([]);
  });
});
