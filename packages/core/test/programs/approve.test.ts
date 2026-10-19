import { createHash } from 'node:crypto';

import { withBrand } from '@suite/brand';
import { isSuiteError, type MainMethods, type SuiteError } from '@suite/contracts';
import { createMainClient, createMainServer, createMemoryPair } from '@suite/rpc';
import { describe, expect, it, vi } from 'vitest';

import { ensureProgramApproved, programHash, type ProgramUse } from '#core/programs/approve';
import { createMemoryStore } from '#core/store/memory';

// ROB-121: a configured program (a transfer tool, the PHP binary, the editor command) runs only once main's "Run a
// program?" box approved it. The approval is stored by program hash, only after the user chose Run. A decline holds for
// the core's session (the security review of #115): the box isn't shown again for that program until a restart.

type ProgramParams = MainMethods['main.confirmProgram']['params'];

const DECLINED_HINT = withBrand('Change the setting, or restart {brand} to be asked again');

const pgDump: ProgramUse = {
  use: 'dumpTool',
  name: 'pg_dump',
  program: '/opt/homebrew/bin/pg_dump',
  args: [],
};

/** A main process whose box answers `answer` (or waits for its signal when 'wait'); records every request. */
function boxMain(answer: unknown = true) {
  const calls: ProgramParams[] = [];
  const signals: AbortSignal[] = [];
  const [client, server] = createMemoryPair();
  createMainServer({
    handlers: {
      'main.confirmProgram': (params, { signal }) => {
        calls.push(params);
        signals.push(signal);
        if (answer === 'wait') return new Promise<never>(() => undefined);
        return { confirmed: answer as boolean };
      },
    },
  }).connect(server);
  return { main: createMainClient(client), calls, signals };
}

async function failure(promise: Promise<unknown>): Promise<SuiteError> {
  try {
    await promise;
  } catch (error) {
    if (isSuiteError(error)) return error;
    throw error;
  }
  throw new Error('Expected a failure');
}

describe('programHash', () => {
  it('is SHA-256 of the JSON of program, use, name, path and arguments', () => {
    const expected = createHash('sha256')
      .update(JSON.stringify(['program', 'dumpTool', 'pg_dump', '/opt/homebrew/bin/pg_dump', []]))
      .digest('hex');
    expect(programHash(pgDump)).toBe(expected);
  });

  it('programHash differs per use for the same program', () => {
    const hashes = [
      programHash(pgDump),
      programHash({ ...pgDump, use: 'restoreTool' }),
      programHash({ ...pgDump, name: 'pg_restore' }),
      programHash({ ...pgDump, program: '/usr/local/bin/pg_dump' }),
      programHash({ ...pgDump, use: 'editor', name: '', args: ['pg_dump {path}'] }),
      programHash({ ...pgDump, use: 'php', name: '' }),
    ];
    expect(new Set(hashes).size).toBe(hashes.length);
  });
});

describe('ensureProgramApproved', () => {
  it('asks main once on the asking window, and stores the hash only after the user chose Run', async () => {
    const store = createMemoryStore();
    const add = vi.spyOn(store.programApprovals, 'add');
    const { main, calls } = boxMain(true);
    await ensureProgramApproved(pgDump, { windowId: 'w1' }, { store, main });
    await ensureProgramApproved(pgDump, { windowId: 'w2' }, { store, main });
    expect(calls).toEqual([
      { windowId: 'w1', use: 'dumpTool', name: 'pg_dump', program: '/opt/homebrew/bin/pg_dump', args: [] },
    ]);
    expect(add).toHaveBeenCalledExactlyOnceWith(programHash(pgDump));
  });

  it('declined: PROMPT_CANCELLED naming the tool; the next ask is refused without the box', async () => {
    const store = createMemoryStore();
    const { main, calls } = boxMain(false);
    const error = await failure(ensureProgramApproved(pgDump, { windowId: 'w1' }, { store, main }));
    expect(error).toMatchObject({
      code: 'PROMPT_CANCELLED',
      message: 'Run a program? was declined for pg_dump',
      data: { use: 'dumpTool' },
    });
    expect(error.message).not.toContain('/opt/homebrew');
    const again = await failure(ensureProgramApproved(pgDump, { windowId: 'w2' }, { store, main }));
    expect(again).toMatchObject({
      code: 'PROMPT_CANCELLED',
      message: 'Run a program? was declined for pg_dump',
      hint: DECLINED_HINT,
      data: { use: 'dumpTool' },
    });
    expect(JSON.stringify(again)).not.toContain('/opt/homebrew');
    expect(calls).toHaveLength(1);
    expect(store.programApprovals.has(programHash(pgDump))).toBe(false);
  });

  it('after a decline, a changed path or another program still asks, and can be approved', async () => {
    const store = createMemoryStore();
    await failure(ensureProgramApproved(pgDump, { windowId: 'w1' }, { store, main: boxMain(false).main }));
    const { main, calls } = boxMain(true);
    const moved = { ...pgDump, program: '/usr/local/bin/pg_dump' };
    const restore = {
      ...pgDump,
      use: 'restoreTool',
      name: 'pg_restore',
      program: '/opt/homebrew/bin/pg_restore',
    } as const;
    const php = { use: 'php', name: '', program: pgDump.program, args: [] } as const;
    for (const use of [moved, restore, php])
      await ensureProgramApproved(use, { windowId: 'w1' }, { store, main });
    expect(calls.map((call) => [call.use, call.program])).toEqual([
      ['dumpTool', moved.program],
      ['restoreTool', restore.program],
      ['php', php.program],
    ]);
    // The declined one stays refused, also by a main that would approve it.
    expect(await failure(ensureProgramApproved(pgDump, { windowId: 'w1' }, { store, main }))).toMatchObject({
      code: 'PROMPT_CANCELLED',
      hint: DECLINED_HINT,
    });
    expect(calls).toHaveLength(3);
  });

  it('a decline holds back nothing approved since', async () => {
    const store = createMemoryStore();
    await failure(ensureProgramApproved(pgDump, { windowId: 'w1' }, { store, main: boxMain(false).main }));
    store.programApprovals.add(programHash(pgDump));
    const { main, calls } = boxMain(false);
    await ensureProgramApproved(pgDump, { windowId: 'w1' }, { store, main });
    expect(calls).toEqual([]);
  });

  it('a new core (a new store) asks again after a decline', async () => {
    const { main, calls } = boxMain(false);
    await failure(ensureProgramApproved(pgDump, { windowId: 'w1' }, { store: createMemoryStore(), main }));
    expect(
      await failure(ensureProgramApproved(pgDump, { windowId: 'w1' }, { store: createMemoryStore(), main })),
    ).toMatchObject({ code: 'PROMPT_CANCELLED', data: { use: 'dumpTool' } });
    expect(calls).toHaveLength(2);
  });

  it('cancelling and having no main are not remembered as a decline', async () => {
    const store = createMemoryStore();
    const [client, server] = createMemoryPair();
    createMainServer({ handlers: {} }).connect(server);
    expect(
      await failure(
        ensureProgramApproved(pgDump, { windowId: null }, { store, main: createMainClient(client) }),
      ),
    ).toMatchObject({ code: 'UNSUPPORTED' });
    expect(
      await failure(
        ensureProgramApproved(
          pgDump,
          { windowId: null, signal: AbortSignal.abort() },
          { store, main: boxMain(false).main },
        ),
      ),
    ).toMatchObject({ code: 'CANCELLED' });
    const waiting = boxMain('wait');
    const controller = new AbortController();
    const pending = failure(
      ensureProgramApproved(
        pgDump,
        { windowId: 'w1', signal: controller.signal },
        { store, main: waiting.main },
      ),
    );
    await vi.waitFor(() => expect(waiting.calls).toHaveLength(1));
    controller.abort();
    expect(await pending).toMatchObject({ code: 'CANCELLED' });
    const { main, calls } = boxMain(true);
    await ensureProgramApproved(pgDump, { windowId: 'w1' }, { store, main });
    expect(calls).toHaveLength(1);
    expect(store.programApprovals.has(programHash(pgDump))).toBe(true);
  });

  it('names PHP and the editor when they are declined', async () => {
    const { main } = boxMain(false);
    const deps = { store: createMemoryStore(), main };
    const php = { use: 'php', name: '', program: '/usr/bin/php', args: [] } as const;
    const editor = { use: 'editor', name: '', program: '/usr/bin/code', args: ['code {path}'] } as const;
    expect((await failure(ensureProgramApproved(php, { windowId: null }, deps))).message).toBe(
      'Run a program? was declined for PHP',
    );
    expect((await failure(ensureProgramApproved(editor, { windowId: null }, deps))).message).toBe(
      'Run a program? was declined for your editor',
    );
  });

  it('approves only a literal true', async () => {
    for (const confirmed of ['yes', 1, {}, [true]]) {
      // A store each: a decline holds for the store's session.
      const store = createMemoryStore();
      const { main, calls } = boxMain(confirmed);
      expect(await failure(ensureProgramApproved(pgDump, { windowId: null }, { store, main }))).toMatchObject(
        {
          code: 'PROMPT_CANCELLED',
        },
      );
      expect(calls).toHaveLength(1);
      expect(store.programApprovals.has(programHash(pgDump))).toBe(false);
    }
  });

  it('with no main process: UNSUPPORTED, so a configured program never runs', async () => {
    const store = createMemoryStore();
    const [client, server] = createMemoryPair();
    createMainServer({ handlers: {} }).connect(server);
    const error = await failure(
      ensureProgramApproved(pgDump, { windowId: null }, { store, main: createMainClient(client) }),
    );
    expect(error).toMatchObject({ code: 'UNSUPPORTED', data: { use: 'dumpTool' } });
    expect(store.programApprovals.has(programHash(pgDump))).toBe(false);
  });

  it('cancelled while the box is open: CANCELLED, the box told to close, nothing stored', async () => {
    const store = createMemoryStore();
    const { main, calls, signals } = boxMain('wait');
    const controller = new AbortController();
    const pending = failure(
      ensureProgramApproved(pgDump, { windowId: 'w1', signal: controller.signal }, { store, main }),
    );
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    controller.abort();
    expect(await pending).toMatchObject({ code: 'CANCELLED' });
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
    expect(store.programApprovals.has(programHash(pgDump))).toBe(false);
  });

  it('already cancelled: CANCELLED without asking, even for an approved program', async () => {
    const store = createMemoryStore();
    store.programApprovals.add(programHash(pgDump));
    const { main, calls } = boxMain(true);
    const signal = AbortSignal.abort();
    expect(
      await failure(ensureProgramApproved(pgDump, { windowId: 'w1', signal }, { store, main })),
    ).toMatchObject({
      code: 'CANCELLED',
    });
    expect(calls).toEqual([]);
  });

  // A native message box doesn't scroll, as for the pre-connect command (security review M1).
  it('refuses to ask for a program the box could not show at once', async () => {
    const { main, calls } = boxMain(true);
    const long = { ...pgDump, program: `/opt/${'a'.repeat(2_100)}/pg_dump` };
    const error = await failure(
      ensureProgramApproved(long, { windowId: null }, { store: createMemoryStore(), main }),
    );
    expect(error).toMatchObject({
      code: 'INVALID_INPUT',
      data: { use: 'dumpTool', reason: 'tooLongToConfirm' },
    });
    expect(calls).toEqual([]);
  });
});
