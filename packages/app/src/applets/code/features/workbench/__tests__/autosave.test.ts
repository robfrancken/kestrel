import type { CodeScratchpadRef } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AUTOSAVE_MS, useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  mountCode,
  otherWindow,
  PROJECT_IDS,
  settle,
  until,
  watchMethod,
  watchToasts,
  type TestApp,
} from './helpers';

// Run-code C4 task 2, Review Focus 3: no lost keystrokes. Personal scratchpads save 500 ms after the last edit, a
// pending save is flushed before anything leaves the text behind, a failed save keeps the text, and a shared
// scratchpad is only ever saved on request.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

async function personal(name: string): Promise<CodeScratchpadRef & { source: 'personal' }> {
  const store = useScratchpadsStore();
  await until(() => store.list.personal.some((pad) => pad.name === name));
  const id = store.list.personal.find((pad) => pad.name === name)?.id ?? '';
  const ref = { source: 'personal' as const, scratchpadId: id };
  await store.load(ref);
  return ref;
}

const savedCode = async (id: string): Promise<string> =>
  (await otherWindow(app as TestApp).code.scratchpads.get({ id })).code;

describe('autosave', () => {
  it('saves a personal scratchpad once, 500 ms after the last edit', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    const ref = await personal('users');
    const updates = watchMethod(app, 'code.scratchpads.update');
    store.editCode(ref, 'return 1;');
    await settle(100);
    store.editCode(ref, 'return 12;');
    const lastEdit = Date.now();
    expect(store.dirty(ref)).toBe(true);
    await until(() => !store.dirty(ref));
    // A busy machine can only make the save later, never earlier.
    expect(updates).toHaveLength(1);
    expect((updates[0] ?? 0) - lastEdit).toBeGreaterThanOrEqual(AUTOSAVE_MS - 20);
    expect(await savedCode(ref.scratchpadId)).toBe('return 12;');
    expect(store.text(ref)).toBe('return 12;');
  });

  it('flushes a pending save on request', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    const ref = await personal('users');
    store.editCode(ref, 'return 5;');
    await store.flush(ref);
    expect(await savedCode(ref.scratchpadId)).toBe('return 5;');
    expect(store.dirty(ref)).toBe(false);
  });

  it('flushes pending saves when the window switches applet', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    await app.shell.commands.execute('app.switchApplet', { appletId: 'code' });
    const ref = await personal('users');
    store.editCode(ref, 'return 6;');
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle(50);
    expect(await savedCode(ref.scratchpadId)).toBe('return 6;');
  });

  it('flushes a pending save when its tab closes', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    const tabs = useWorkbenchTabsStore();
    const ref = await personal('users');
    const tab = await tabs.open(ref);
    store.editCode(ref, 'return 10;');
    await tabs.close(tab);
    expect(await savedCode(ref.scratchpadId)).toBe('return 10;');
    expect(tabs.tabs).toEqual([]);
  });

  it('flushes a pending save when another scratchpad is shown', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    const tabs = useWorkbenchTabsStore();
    const ref = await personal('users');
    const first = await tabs.open(ref);
    await tabs.open(await personal('scratch'));
    await tabs.activate(first);
    store.editCode(ref, 'return 11;');
    await tabs.open(await personal('scratch'));
    expect(await savedCode(ref.scratchpadId)).toBe('return 11;');
  });

  it('saves a pending edit when the window goes away', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    const ref = await personal('users');
    const updates = watchMethod(app, 'code.scratchpads.update');
    store.editCode(ref, 'return 12;');
    const edited = Date.now();
    window.dispatchEvent(new Event('pagehide'));
    await until(() => !store.dirty(ref));
    // Sent at once, not when the 500 ms debounce would have.
    expect((updates[0] ?? Infinity) - edited).toBeLessThan(AUTOSAVE_MS / 2);
    expect(await savedCode(ref.scratchpadId)).toBe('return 12;');
  });

  it('leaves no save behind when the app shuts down', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    const ref = await personal('users');
    const updates = watchMethod(app, 'code.scratchpads.update');
    store.editCode(ref, 'return 13;');
    app.shell.dispose();
    // A timer firing now would find no feature and fail unhandled (Vitest reports those).
    await settle(AUTOSAVE_MS + 100);
    expect(updates).toEqual([]);
  });

  it('keeps the text and says so when a save fails', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    const toasts = watchToasts(app);
    const ref = await personal('users');
    await otherWindow(app).code.scratchpads.remove({ id: ref.scratchpadId });
    store.editCode(ref, 'return 7;');
    await store.flush(ref);
    expect(store.text(ref)).toBe('return 7;');
    expect(store.dirty(ref)).toBe(true);
    expect(toasts.map((toast) => [toast.kind, toast.title])).toEqual([
      ['error', 'The scratchpad couldn’t be saved'],
    ]);
  });

  it('never saves a shared scratchpad by itself', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    const ref: CodeScratchpadRef = {
      source: 'shared',
      projectId: PROJECT_IDS.shop,
      fileName: 'top-customers.php',
    };
    await until(() => store.list.shared.length > 0);
    await store.load(ref);
    store.editCode(ref, 'return 8;');
    await store.flush();
    await settle(600);
    const list = await otherWindow(app).code.scratchpads.list({ projectId: PROJECT_IDS.shop });
    expect(list.shared[0]?.code).toContain('withSum');
    expect(store.dirty(ref)).toBe(true);
    await store.saveShared(ref);
    const after = await otherWindow(app).code.scratchpads.list({ projectId: PROJECT_IDS.shop });
    expect(after.shared[0]?.code).toBe('return 8;');
    expect(store.dirty(ref)).toBe(false);
  });

  it('saves an edited shared scratchpad as a personal copy in its Project', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    const ref: CodeScratchpadRef = {
      source: 'shared',
      projectId: PROJECT_IDS.shop,
      fileName: 'top-customers.php',
    };
    await until(() => store.list.shared.length > 0);
    await store.load(ref);
    store.editCode(ref, 'return 9;');
    const copy = await store.saveAsPersonalCopy(ref);
    expect(copy).toMatchObject({ name: 'top-customers', code: 'return 9;', projectId: PROJECT_IDS.shop });
    expect(store.list.personal.some((pad) => pad.id === copy.id)).toBe(true);
  });
});
