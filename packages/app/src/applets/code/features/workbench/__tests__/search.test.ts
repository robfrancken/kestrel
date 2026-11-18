import { afterEach, describe, expect, it } from 'vitest';

import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  byTestId,
  mountCode,
  PROJECT_IDS,
  settle,
  until,
  waitFor,
  watchToasts,
  type TestApp,
} from './helpers';

// UI design pass principle 9 (UI-19; board ShellPalette): Search finds your scratchpads by name. With shop open, its
// own come under Go to; the global scratch comes under In other Projects as No Project, and choosing it switches the
// window to No project first, with a toast, then opens it.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function search(target: TestApp, query: string): Promise<void> {
  target.shell.palette.value = true;
  await settle();
  const input = byTestId('shell.palette.input') as HTMLInputElement;
  input.value = query;
  input.dispatchEvent(new Event('input'));
  await settle();
}

describe('Search’s scratchpads', () => {
  it('lists the Project’s under Go to, and opens a global one under No project first', async () => {
    app = await mountCode();
    const toasts = watchToasts(app);
    const pads = await app.mock.createClient().code.scratchpads.list({ projectId: PROJECT_IDS.shop });
    const users = pads.personal.find((pad) => pad.name === 'users');
    const scratch = pads.personal.find((pad) => pad.name === 'scratch');
    await search(app, 'users');
    expect(
      (await waitFor(`shell.palette.goTo.code.scratchpads.${users?.id}`))
        .closest('[role="group"]')
        ?.getAttribute('aria-label'),
    ).toBe('Go to');

    await search(app, 'scratch');
    const other = await waitFor(`shell.palette.elsewhere.code.scratchpads.${scratch?.id}`);
    expect(other.textContent).toContain('No Project');
    expect(other.textContent).toContain('Switches Project');
    other.click();
    await until(() => useWorkbenchTabsStore().active?.title === 'scratch');
    expect(app.shell.workspace.activeProject).toBeNull();
    expect(toasts.some((toast) => toast.title === 'Switched to No Project to show scratch.')).toBe(true);
  });

  it('keeps everything under Go to with the Projects lab off', async () => {
    app = await mountCode({ settings: { 'labs.projects': false }, project: null });
    const pads = await app.mock.createClient().code.scratchpads.list({ projectId: PROJECT_IDS.shop });
    const orders = pads.personal.find((pad) => pad.name === 'orders');
    await search(app, 'orders');
    await waitFor(`shell.palette.goTo.code.scratchpads.${orders?.id}`);
    expect(byTestId(`shell.palette.elsewhere.code.scratchpads.${orders?.id}`)).toBeNull();
  });
});
