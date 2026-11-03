import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  CONNECTION_IDS,
  eventually,
  findRef,
  mountStructure,
  settle,
  waitFor,
  type TestApp,
} from './helpers';
import { off } from '#app/shell/__tests__/tooltip';

// Review changes when structure.preview fails (review of #543): the dialog says the changes couldn't be prepared,
// rather than "No statements to apply" or a wait that never ends.

vi.mock('../composables/apply', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../composables/apply')>();
  return {
    ...actual,
    createStructureApply: (...args: Parameters<typeof actual.createStructureApply>) => ({
      ...actual.createStructureApply(...args),
      preview: () => Promise.reject(new Error('the core went away')),
    }),
  };
});

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(async () => {
  app?.unmount();
  app = null;
  await settle();
});

describe('a failed preview', () => {
  it('says the changes couldn’t be prepared and keeps Apply disabled', async () => {
    app = await mountStructure(CONNECTION_IDS.localSqlite);
    const ref = await findRef(app, CONNECTION_IDS.localSqlite, 'store_hours');
    await app.shell.featureContext.commands.execute('structure.drop', { ref });
    await waitFor('structure.review', 20_000);
    await eventually(() =>
      expect(byTestId('structure.review.disabledReason')?.textContent?.trim()).toBe(
        "These changes couldn't be prepared: see the error above",
      ),
    );
    expect(byTestId('structure.review')?.textContent).toContain('the core went away');
    expect(off('structure.review.apply')).toBe(true);
  });
});
