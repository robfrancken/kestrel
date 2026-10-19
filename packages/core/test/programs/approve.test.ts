import { createHash } from 'node:crypto';

import { isSuiteError, type MainMethods, type SuiteError } from '@suite/contracts';
import { createMainClient, createMainServer, createMemoryPair } from '@suite/rpc';
import { describe, expect, it, vi } from 'vitest';

import { ensureProgramApproved, programHash, type ProgramUse } from '#core/programs/approve';
import { createMemoryStore } from '#core/store/memory';

// ROB-121: a configured program (a transfer tool, the PHP binary, the editor command) runs only once main's "Run a
// program?" box approved it. The approval is stored by program hash, only after the user chose Run.

type ProgramParams = MainMethods['main.confirmProgram']['params'];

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

  it('declined: PROMPT_CANCELLED naming the tool, nothing stored, and the next run asks again', async () => {
    const store = createMemoryStore();
    const { main, calls } = boxMain(false);
    const error = await failure(ensureProgramApproved(pgDump, { windowId: 'w1' }, { store, main }));
    expect(error).toMatchObject({
      code: 'PROMPT_CANCELLED',
      message: 'Run a program? was declined for pg_dump',
      data: { use: 'dumpTool' },
    });
    expect(error.message).not.toContain('/opt/homebrew');
    await failure(ensureProgramApproved(pgDump, { windowId: 'w1' }, { store, main }));
    expect(calls).toHaveLength(2);
    expect(store.programApprovals.has(programHash(pgDump))).toBe(false);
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
    const store = createMemoryStore();
    for (const confirmed of ['yes', 1, {}, [true]]) {
      const { main } = boxMain(confirmed);
      expect(await failure(ensureProgramApproved(pgDump, { windowId: null }, { store, main }))).toMatchObject(
        {
          code: 'PROMPT_CANCELLED',
        },
      );
    }
    expect(store.programApprovals.has(programHash(pgDump))).toBe(false);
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
