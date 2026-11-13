import type { PromptRequest } from '@suite/contracts';
import { PROJECT_IDS } from '@suite/mock-core/testing';
import type { RpcMessage } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, mountTestApp, settle, waitFor, type TestApp } from '#app/shell/__tests__/harness';
import type { FeatureEntry } from '#app/shell/registry';
import feature from '../feature';
import catalog from '../locales/en.json';
import { off } from '#app/shell/__tests__/tooltip';

// database.cloneTables (capture and snapshot design §10.2, §13 and §16.4, WP 13.19c, workflow 11, XFER-5): a Project
// hands over two environments and the tables to clone. The dialog opens with the plan, and nothing runs on arrival:
// the masking table (each column, its function and why), the text and JSON columns to check by hand, what masking
// doesn't promise, and every step as text. Clone applies that plan, the core's approval answered; the target's name
// can change, which plans again before anything can run.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function mount(): Promise<{
  app: TestApp;
  asked: PromptRequest[];
  sent: { method: string; params: unknown }[];
}> {
  const features: FeatureEntry[] = [{ feature, applet: 'database' }];
  const mounted = await mountTestApp({ features, catalogs: [catalog], scenario: 'projects' });
  const core = mounted.shell.featureContext.core;
  const asked: PromptRequest[] = [];
  core.on('prompt.request', (request) => {
    asked.push(request);
    if (request.kind !== 'confirm') return;
    void core.prompts.respond({
      promptId: request.promptId,
      response: {
        kind: 'confirm',
        confirmed: true,
        ...(request.typed ? { typedText: request.typed.expected } : {}),
      },
    });
  });
  const sent: { method: string; params: unknown }[] = [];
  const transport = mounted.transport();
  const send = transport.send.bind(transport);
  transport.send = (message: RpcMessage) => {
    if (message.t === 'req' && message.method.startsWith('snapshots.'))
      sent.push({ method: message.method, params: message.params });
    send(message);
  };
  app = mounted;
  return { app: mounted, asked, sent };
}

const handOver = (target: TestApp, fromEnv = 'staging') =>
  target.shell.commands.execute('database.cloneTables', {
    projectId: PROJECT_IDS.shop,
    payload: { fromEnv, toEnv: 'local', tables: ['customers', 'orders'], masking: 'project' },
  });

const rows = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];

describe('database.cloneTables', () => {
  it('opens with the plan, the masking table and its limits, and runs nothing on arrival', async () => {
    const { app: mounted, sent } = await mount();
    await handOver(mounted);
    await waitFor('clone.dialog');
    await vi.waitFor(() => expect(rows('clone.masking.row').length).toBeGreaterThan(0));
    expect(byTestId('clone.source')?.textContent).toContain('staging');
    expect(byTestId('clone.limits')?.textContent).toContain('not anonymisation');
    const masked = rows('clone.masking.row').map((row) => row.textContent ?? '');
    expect(masked.some((text) => text.includes('email'))).toBe(true);
    expect(rows('clone.step').length).toBeGreaterThan(0);
    // UI-27 (board NebClone): source → target as pills with their environments, each masked column with its badge.
    expect(byTestId('clone.from')?.querySelector('[data-testid^="shared.environmentBadge."]')).not.toBeNull();
    expect(byTestId('clone.into')?.querySelector('[data-testid^="shared.environmentBadge."]')).not.toBeNull();
    expect(rows('clone.masking.row')[0]?.querySelector('[data-tone="info"]')).not.toBeNull();
    expect(sent.map((s) => s.method)).toEqual(['snapshots.plan']);
    expect(sent[0]?.params).toMatchObject({
      action: 'clone',
      from: { tables: ['customers', 'orders'] },
      masking: 'project',
    });
  });

  it('clones with the plan it showed, answering the core’s approval', async () => {
    const { app: mounted, sent, asked } = await mount();
    await handOver(mounted);
    await waitFor('clone.dialog');
    await vi.waitFor(() => expect(off('clone.apply')).toBe(false));
    byTestId('clone.apply')?.click();
    await vi.waitFor(() => expect(sent.map((s) => s.method)).toContain('snapshots.apply'));
    const applied = sent.find((s) => s.method === 'snapshots.apply')?.params as { planId: string };
    expect(applied.planId).toMatch(/^snap_plan_/);
    await vi.waitFor(() => expect(byTestId('clone.dialog')).toBeNull());
    expect(asked.some((request) => request.kind === 'confirm')).toBe(true);
  });

  it('plans again when the target’s name changes, before Clone can run', async () => {
    const { app: mounted, sent } = await mount();
    await handOver(mounted);
    await waitFor('clone.dialog');
    await vi.waitFor(() => expect(off('clone.apply')).toBe(false));
    const input = byTestId('clone.database') as HTMLInputElement;
    expect(byTestId('clone.stale')).toBeNull();
    input.value = 'shop_copy';
    input.dispatchEvent(new Event('input'));
    await settle();
    expect(off('clone.apply')).toBe(true);
    expect(byTestId('clone.stale')?.textContent).toContain('Press Preview again');
    byTestId('clone.plan')?.click();
    await vi.waitFor(() => expect(sent.filter((s) => s.method === 'snapshots.plan')).toHaveLength(2));
    expect(sent.at(-1)?.params).toMatchObject({ into: { database: 'shop_copy' } });
    await vi.waitFor(() =>
      expect(byTestId('clone.apply')?.textContent?.trim()).toMatch(/^(Replace|Create) shop_copy$/),
    );
    expect(byTestId('clone.stale')).toBeNull();
  });

  it('names the connection the clone writes to', async () => {
    const { app: mounted } = await mount();
    await handOver(mounted);
    await waitFor('clone.dialog');
    expect(document.querySelector('label[for="clone-database"]')?.textContent).toMatch(
      /^Database on .+ to replace or create$/,
    );
    expect(byTestId('clone.plan')?.textContent?.trim()).toBe('Preview');
  });

  it('shows the core’s refusal of a production source, and clones nothing', async () => {
    const { app: mounted, sent } = await mount();
    await handOver(mounted, 'production');
    await waitFor('clone.dialog');
    await vi.waitFor(() => expect(byTestId('shared.errorBlock')).not.toBeNull());
    expect(off('clone.apply')).toBe(true);
    expect(sent.map((s) => s.method)).toEqual(['snapshots.plan']);
  });

  it('says why Clone is disabled: a failed preview, then no target name', async () => {
    const { app: mounted } = await mount();
    await handOver(mounted, 'production');
    await waitFor('clone.dialog');
    const reason = (): string | null => byTestId('clone.disabledReason')?.textContent?.trim() ?? null;
    await vi.waitFor(() =>
      expect(reason()).toBe('The preview failed: fix the problem above, then press Preview again'),
    );
    const input = byTestId('clone.database') as HTMLInputElement;
    input.value = '  ';
    input.dispatchEvent(new Event('input'));
    await settle();
    expect(reason()).toBe('Enter the database to clone into');
    expect(off('clone.apply')).toBe(true);
  });
});
