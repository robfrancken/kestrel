import { describe, expect, it } from 'vitest';

import { readServerFacts } from '../src/connect';
import { fakeTds } from './support';

// The security review of #436, item 3: the facts query after login honours the connect's signal and its deadline, and
// closes the connection when it stops waiting.

describe('readServerFacts', () => {
  it('reads the facts', async () => {
    const port = fakeTds(() => ({ events: [{ columns: [] }, { row: ['16.0.4215.2', 3, 57] }] }));
    expect(await readServerFacts(port, new AbortController().signal, 1000)).toEqual(['16.0.4215.2', 3, 57]);
  });

  it('stops on the signal and closes the connection', async () => {
    const port = fakeTds(() => ({ hang: true }));
    const controller = new AbortController();
    const reading = readServerFacts(port, controller.signal, 60_000);
    controller.abort();
    await expect(reading).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(port.dead).toBe(true);
  });

  it('stops at the deadline and closes the connection', async () => {
    const port = fakeTds(() => ({ hang: true }));
    await expect(readServerFacts(port, new AbortController().signal, 10)).rejects.toMatchObject({
      code: 'CONNECTION_TIMEOUT',
    });
    expect(port.dead).toBe(true);
  });
});
