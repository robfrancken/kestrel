import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { AiRequest, EnvironmentTag, EventPayload } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import Database from 'better-sqlite3';
import { afterEach, beforeEach } from 'vitest';

import { createTarget, type Target } from '../contract/_harness/targets';
import { startProvider, type LocalProvider } from './provider';

// WP 5.16 PR 9 (acceptance 1 to 3 end to end): the real core (the contract suite's core target), driven over RPC by a
// window, with SQLite databases in a temporary folder and a local provider on loopback that speaks both dialects. The
// harness saves two connections, shop-local (local) and shop-live (production), each with `orders (id, note)`, and two
// providers at the local one, an Anthropic one with a key and an OpenAI-compatible one without.

export const KEY = 'sk-ant-harness-key-7f3a9c21d05e';

export interface AiHarness {
  app: CoreClient;
  target: Target;
  provider: LocalProvider;
  ids: { local: string; live: string };
  /** The two providers' ids. */
  providers: { anthropic: string; openai: string };
  /** Every ai.finished the window got. */
  finished: EventPayload<'ai.finished'>[];
  /** The answer's text so far, by run. */
  text(runId: string): string;
  /** A request about `connectionId` (or none), as the assistant sends one. */
  request(overrides?: Partial<AiRequest>): AiRequest;
  /** Previews and sends `request`, then waits for its finish. */
  send(request: AiRequest): Promise<{
    preview: Awaited<ReturnType<CoreClient['ai']['context']>>;
    done: EventPayload<'ai.finished'>;
  }>;
  /** Runs `sql` on a tab of `connectionId` and resolves with its result, once its rows are stored. */
  resultOf(connectionId: string, sql: string): Promise<string>;
}

function database(file: string): void {
  const db = new Database(file);
  try {
    db.exec(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, note TEXT NOT NULL); INSERT INTO orders (note) VALUES ('first'), ('second')",
    );
  } finally {
    db.close();
  }
}

type WaitedEvent = 'ai.finished' | 'query.resultOpened' | 'query.runFinished';

/** The next `event` the window gets that `match` accepts. */
function nextEvent<E extends WaitedEvent>(
  app: CoreClient,
  event: E,
  match: (payload: EventPayload<E>) => boolean = () => true,
): Promise<EventPayload<E>> {
  return new Promise((resolve) => {
    const off = app.on(event, (payload: unknown) => {
      const typed = payload as EventPayload<E>;
      if (!match(typed)) return;
      off();
      resolve(typed);
    });
  });
}

export function useAiHarness(): AiHarness {
  const harness = {} as AiHarness;
  let work = '';
  const texts = new Map<string, string>();

  async function sqlite(name: string, environment: EnvironmentTag): Promise<string> {
    const file = path.join(work, `${name}.sqlite`);
    database(file);
    await harness.target.chooseFiles([file], 'database');
    const { id } = await harness.app.connections.save({
      draft: {
        name,
        engine: 'sqlite',
        groupId: null,
        color: null,
        environment,
        safeMode: 'default',
        host: null,
        port: null,
        socketPath: null,
        database: null,
        user: null,
        file,
        ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
        ssh: null,
        options: {},
        secretPolicy: {},
      },
    });
    await harness.app.connections.open({ id });
    return id;
  }

  beforeEach(async () => {
    work = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-ai-harness-')));
    harness.provider = await startProvider();
    harness.target = createTarget('core');
    harness.app = harness.target.openWindow();
    harness.finished = [];
    texts.clear();
    harness.app.on('ai.delta', ({ runId, text }) => texts.set(runId, (texts.get(runId) ?? '') + text));
    harness.app.on('ai.finished', (done) => harness.finished.push(done));
    harness.ids = {
      local: await sqlite('shop-local', 'local'),
      live: await sqlite('shop-live', 'production'),
    };
    await harness.app.ai.setEnabled({ enabled: true });
    const anthropic = await harness.app.ai.providers.save({
      provider: {
        kind: 'anthropic',
        name: 'Anthropic (local)',
        baseUrl: harness.provider.origin,
        model: 'claude-sonnet-local',
      },
    });
    await harness.app.ai.providers.setKey({ id: anthropic.id, key: KEY });
    const openai = await harness.app.ai.providers.save({
      provider: {
        kind: 'openaiCompatible',
        name: 'Ollama (local)',
        baseUrl: `${harness.provider.origin}/v1`,
        model: 'local-model',
      },
    });
    harness.providers = { anthropic: anthropic.id, openai: openai.id };
  });

  harness.text = (runId) => texts.get(runId) ?? '';
  harness.request = (overrides = {}) => ({
    providerId: null,
    task: 'generate',
    prompt: 'Mark the first order as checked',
    connectionId: null,
    database: null,
    schema: null,
    sql: null,
    error: null,
    plan: null,
    rows: null,
    ...overrides,
  });
  harness.send = async (request) => {
    const preview = await harness.app.ai.context({ request });
    const { runId } = await harness.app.ai.complete({ contextHash: preview.hash });
    const done =
      harness.finished.find((f) => f.runId === runId) ??
      (await nextEvent(harness.app, 'ai.finished', (f) => f.runId === runId));
    return { preview, done };
  };
  harness.resultOf = async (connectionId, sql) => {
    const opened = nextEvent(harness.app, 'query.resultOpened');
    const finished = nextEvent(harness.app, 'query.runFinished');
    const started = await harness.app.query.run({
      connectionId,
      sessionKey: 'tab:harness',
      sql,
      sqlOffset: 0,
    });
    if (started.status !== 'started') throw new Error('expected the read to run');
    const { resultId } = (await opened).result;
    await finished;
    return resultId;
  };

  afterEach(async () => {
    harness.target.close();
    await harness.provider.close();
    rmSync(work, { recursive: true, force: true });
  });

  return harness;
}
