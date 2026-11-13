import http from 'node:http';
import type { AddressInfo } from 'node:net';

import type { CoreClient } from '@suite/rpc';

import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { newQuery, openSqlite } from './helpers';

// WPs 5.16 and 5.17 PR 9 against the real core and a local OpenAI-compatible provider on loopback, which answers every
// completion with a write in a sql fence. With AI off nothing of the assistant shows. With AI on and a SQLite
// connection opted in: Ask shows the exact context first, the answer comes back as a suggestion that runs nothing,
// Tab accepts it, and running it asks first with the AI origin, as AI text asks before every write. Settings → AI
// lists the provider, says where it sends, and turning AI off hides the assistant again. Written in PR 9; it runs in
// the daily dev run, never in a feature branch.

const ANSWER = "```sql\nUPDATE suite_customers SET name = 'Ada L.' WHERE id = 1;\n```";

interface LocalProvider {
  origin: string;
  /** The user text of every completion, in order. */
  sent: string[];
  close(): Promise<void>;
}

/** An OpenAI-compatible provider on loopback: a model list, and the answer streamed in two pieces. */
function startProvider(): Promise<LocalProvider> {
  const sent: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'local-model' }] }));
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: { role: string; content: string }[];
      };
      sent.push(body.messages.find((m) => m.role === 'user')?.content ?? '');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const half = Math.floor(ANSWER.length / 2);
      for (const content of [ANSWER.slice(0, half), ANSWER.slice(half)])
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        sent,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      }),
    ),
  );
}

/**
 * The connection's history, newest first, as entry ids. Opening the fixture records its four seeding statements
 * (`loadFixture` runs them through query.run), so the AI step is judged by what it adds: nothing (AI-6, AI-7).
 */
const historyIds = async (core: CoreClient, connectionId: string): Promise<string[]> =>
  (await core.history.search({ connectionId, limit: 50 })).map((entry) => entry.id);

let provider: LocalProvider;
test.beforeEach(async () => {
  provider = await startProvider();
});
test.afterEach(async () => {
  await provider.close();
});

test.describe('on SQLite', () => {
  test.use({ requires: ['sqlite'] });

  test(
    'Ask shows the context first, suggests SQL that runs nothing, and running it asks with the AI origin',
    { tag: ['@AI-4', '@AI-5', '@AI-6', '@AI-8'] },
    async ({ page, core, pick }) => {
      await core.ai.setEnabled({ enabled: true });
      await core.ai.providers.save({
        provider: {
          kind: 'openaiCompatible',
          name: 'Local',
          baseUrl: `${provider.origin}/v1`,
          model: 'local-model',
        },
      });
      const connection = await openSqlite(page, core, pick);
      await core.ai.access.set({ connectionId: connection.id, enabled: true });
      const seeded = await historyIds(core, connection.id);

      const editor = await newQuery(page);
      await editor.content.click();
      await page.keyboard.press('ControlOrMeta+L');
      await expect(page.getByTestId('aiAssistant.ask')).toBeVisible();
      await page.getByTestId('aiAssistant.ask.prompt').fill('Rename the first customer');
      await page.getByTestId('aiAssistant.ask.send').click();

      // The first send for this connection and provider shows the exact text, and the provider gets exactly that.
      const dialog = page.getByTestId('aiAssistant.context.dialog');
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId('aiAssistant.context.where')).toContainText('127.0.0.1');
      const shown = (await page.getByTestId('aiAssistant.context.user').textContent()) ?? '';
      expect(shown).toContain('suite_customers');
      expect(shown).not.toContain('ada@example.com');
      await page.getByTestId('aiAssistant.context.send').click();
      await expect(dialog).toBeHidden();
      await expect.poll(() => provider.sent.length).toBe(1);
      expect(provider.sent[0]).toBe(shown);

      // A suggestion: nothing in the editor until Tab accepts it, and nothing runs.
      await expect(page.getByTestId('aiAssistant.ask')).toBeHidden();
      await page.keyboard.press('Tab');
      await expect(editor.content).toContainText("UPDATE suite_customers SET name = 'Ada L.' WHERE id = 1;");
      expect(await historyIds(core, connection.id)).toEqual(seeded);

      // Running it asks first, as AI text does before every write, whatever the level.
      await page.keyboard.press('ControlOrMeta+Enter');
      await expect(page.getByTestId('safety.confirm.dialog')).toBeVisible();
      await expect(page.getByTestId('safety.confirm.origin')).toContainText('AI');
      await page.getByTestId('safety.confirm.confirm').click();
      await expect
        .poll(async () => (await core.history.search({ connectionId: connection.id, limit: 1 }))[0]?.origin)
        .toBe('ai');
    },
  );

  test(
    'Explain with AI answers in the side panel, and runs nothing',
    { tag: ['@AI-7'] },
    async ({ page, core, pick }) => {
      await core.ai.setEnabled({ enabled: true });
      await core.ai.providers.save({
        provider: {
          kind: 'openaiCompatible',
          name: 'Local',
          baseUrl: `${provider.origin}/v1`,
          model: 'local-model',
        },
      });
      const connection = await openSqlite(page, core, pick);
      await core.ai.access.set({ connectionId: connection.id, enabled: true });
      const seeded = await historyIds(core, connection.id);
      const editor = await newQuery(page);
      await editor.type('SELECT * FROM suite_customers WHERE id = 1');
      const { shell } = pagesFor(page);
      await (await shell.queryMenuItem('explainAi')).click();
      await page.getByTestId('aiAssistant.context.send').click();
      await expect(page.getByTestId('aiAssistant.panel')).toBeVisible();
      await expect(page.getByTestId('aiAssistant.panel.heading')).toHaveText('Explain query');
      await expect(page.getByTestId('aiAssistant.panel')).toContainText('UPDATE suite_customers');
      await expect.poll(() => provider.sent.length).toBe(1);
      expect(provider.sent[0]).toContain('SELECT * FROM suite_customers WHERE id = 1');
      expect(await historyIds(core, connection.id)).toEqual(seeded);
    },
  );

  test(
    'nothing of the assistant shows while AI is off; Settings → AI lists the provider and where it sends',
    { tag: ['@AI-1', '@AI-9'] },
    async ({ page, core, pick }) => {
      await openSqlite(page, core, pick);
      await newQuery(page);
      const { shell } = pagesFor(page);
      // The AI actions live in the query's ··· menu (UI-4b): open it to look, close it before moving on.
      const askAiShown = async (): Promise<number> => {
        await shell.queryMenuItem('runAll');
        const count = await page.getByTestId('query.toolbar.askAi').count();
        await page.keyboard.press('Escape');
        return count;
      };
      expect(await askAiShown()).toBe(0);

      await core.ai.setEnabled({ enabled: true });
      const local = await core.ai.providers.save({
        provider: {
          kind: 'openaiCompatible',
          name: 'Local',
          baseUrl: `${provider.origin}/v1`,
          model: 'local-model',
        },
      });
      await expect.poll(askAiShown).toBe(1);

      const { settings } = pagesFor(page);
      await settings.open();
      await settings.section('ai');
      await expect(page.getByTestId(`ai-settings.provider.${local.id}`)).toBeVisible();
      await expect(page.getByTestId(`ai-settings.provider.${local.id}.where`)).toContainText('127.0.0.1');

      await core.ai.setEnabled({ enabled: false });
      await settings.close();
      await expect.poll(askAiShown).toBe(0);
      expect(provider.sent).toEqual([]);
    },
  );
});
