import { FileText } from '@lucide/vue';
import { describe, expect, expectTypeOf, it } from 'vitest';

import type { TabOf, TabTypeDefinition } from '../types';

// Database 1.x §6.2 (WP 10.4): a tab type's status (the tab strip's dot and tooltip) and the tabs that come back
// with `startup.restoreTabs` off, checked by `pnpm typecheck`.

interface FilePayload {
  file?: { path: string; modified: boolean };
}

const fileTabs: TabTypeDefinition<FilePayload> = {
  type: 'query',
  component: () => Promise.resolve({}),
  icon: FileText,
  title: (tab) => tab.payload.file?.path.split('/').pop() ?? 'Untitled',
  status: (tab) =>
    tab.payload.file ? { modified: tab.payload.file.modified, description: tab.payload.file.path } : null,
  restoreAlways: (tab) => tab.payload.file?.modified === true,
};

const tab = (payload: FilePayload): TabOf<FilePayload> => ({
  id: 't1',
  type: 'query',
  title: 'orders.sql',
  connectionId: 'c1',
  pinned: false,
  payload,
});

describe('TabTypeDefinition status and restoreAlways (database 1.x §6.2)', () => {
  it('reports a modified file tab and keeps it when tabs are not restored', () => {
    const modified = tab({ file: { path: '/Users/me/q/orders.sql', modified: true } });
    expect(fileTabs.status?.(modified)).toEqual({ modified: true, description: '/Users/me/q/orders.sql' });
    expect(fileTabs.restoreAlways?.(modified)).toBe(true);
    const untitled = tab({});
    expect(fileTabs.status?.(untitled)).toBeNull();
    expect(fileTabs.restoreAlways?.(untitled)).toBe(false);
  });

  it('leaves both optional, so existing tab types keep compiling', () => {
    expectTypeOf<TabTypeDefinition<FilePayload>['status']>().toEqualTypeOf<
      | ((tab: TabOf<FilePayload>) => { modified: boolean; description?: string; count?: number } | null)
      | undefined
    >();
    expectTypeOf<TabTypeDefinition<FilePayload>['restoreAlways']>().toEqualTypeOf<
      ((tab: TabOf<FilePayload>) => boolean) | undefined
    >();
  });
});
