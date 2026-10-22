import { describe, expect, it } from 'vitest';

import handlers from '#core/applets/sites/handlers/sites';

// Local sites design §10.1 (2.28.0): personal processes arrive with WP 13.8, behind main's "Run a program?" box. Until
// then sites.create and sites.update refuse a patch that sets one, rather than silently dropping its command.

const ctx = {} as never;
const personal = { worker: { run: ['php', 'worker.php'] } };

describe('personal processes before WP 13.8', () => {
  it('are refused by sites.create and sites.update, naming the WP', async () => {
    const create = handlers['sites.create'];
    const update = handlers['sites.update'];
    await expect(
      Promise.resolve().then(() => create?.({ rootPath: '/x', processes: personal }, ctx)),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED', message: expect.stringContaining('13.8') as string });
    await expect(
      Promise.resolve().then(() =>
        update?.({ siteId: 's1', patch: { processes: { web: { port: true } } } }, ctx),
      ),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
});
