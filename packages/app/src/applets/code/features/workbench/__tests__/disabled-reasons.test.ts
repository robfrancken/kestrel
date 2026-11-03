import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, click, mountCode, openMenu, openScratchpad, settle, waitFor, type TestApp } from './helpers';

// UI clarity, pass 2 (2026-11-03): the user can tell why a button is off before pressing it. A disabled button's
// tooltip gives the first reason it is off, and changes as that reason goes away. The tooltip is the button's `title`.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const titleOf = (testId: string): string | null => byTestId(testId)?.getAttribute('title') ?? null;

async function choose(item: string): Promise<void> {
  await openMenu('code.target.trigger');
  await click(item);
  await settle(20);
}

describe('disabled buttons say why', () => {
  it('Configure target’s Save asks for a folder, then says nothing once one is given', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await choose('code.target.environment.staging');
    await choose('code.target.configure');
    const kind = (await waitFor('code.targetDialog.kind')) as HTMLSelectElement;
    kind.value = 'server';
    kind.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(20);
    expect(titleOf('code.targetDialog.save')).toBe('Give a folder that starts with /, and for Docker a service.');
    const path = byTestId('code.targetDialog.path') as HTMLInputElement;
    path.value = '/var/www/html';
    path.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(titleOf('code.targetDialog.save')).toBeNull();
  });
});
