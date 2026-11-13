import { CONNECTION_IDS, MOCK_DIFF_ID } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, mountTestApp, openConnection, waitFor, type TestApp } from '#app/shell/__tests__/harness';
import type { FeatureEntry } from '#app/shell/registry';
import feature from '../feature';
import catalog from '../locales/en.json';

// database.openSnapshotDiff (capture and snapshot design §14 and §16.4, WP 13.19b): review's finding and sites'
// snapshot list hand over a step diff's id; the view reads it with snapshots.diff.get and shows each changed table's
// inserted, updated and deleted rows by key, a keyless table's count, and secret columns as [redacted]. It is not a
// link and has nothing to run. A diff the core no longer keeps says so.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function mount(open = true): Promise<TestApp> {
  const features: FeatureEntry[] = [{ feature, applet: 'database' }];
  const mounted = await mountTestApp({ features, catalogs: [catalog] });
  if (open) await openConnection(mounted, CONNECTION_IDS.localSqlite);
  app = mounted;
  return mounted;
}

const show = (target: TestApp, diffId: string) =>
  target.shell.commands.execute('database.openSnapshotDiff', { payload: { diffId } });

const tableEl = (name: string) =>
  document.querySelector<HTMLElement>(`[data-testid="snapshotDiff.table"][data-table="${name}"]`);

describe('database.openSnapshotDiff', () => {
  it('shows each changed table’s rows by key, a keyless table’s count, and secret columns redacted', async () => {
    const mounted = await mount();
    await show(mounted, MOCK_DIFF_ID);
    await waitFor('snapshotDiff.tab');
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[data-testid="snapshotDiff.table"]')).toHaveLength(4),
    );
    expect(byTestId('snapshotDiff.summary')?.textContent).toContain('4 tables changed');

    const refunds = tableEl('refunds')!;
    expect(refunds.querySelector('[data-testid="snapshotDiff.inserted"]')?.textContent).toContain('pending');
    expect(refunds.textContent).toContain('10.00');
    const orders = tableEl('orders')!;
    const update = orders.querySelector('[data-testid="snapshotDiff.update"]')!;
    expect(update.textContent).toContain('id = 1042');
    expect(update.textContent).toContain('paid');
    expect(update.textContent).toContain('refund_pending');
    const users = tableEl('users')!;
    expect(users.querySelector('[data-cell="redacted"]')?.textContent).toContain('[redacted]');
    expect(
      tableEl('audit_log')?.querySelector('[data-testid="snapshotDiff.keyless"]')?.textContent,
    ).toContain('2 rows added or removed');
    // How to read it (the review of #374): a dropped column, a keyless table, a secret key column.
    const notes = byTestId('snapshotDiff.notes')?.textContent ?? '';
    expect(notes).toContain('NULL');
    expect(notes).toContain('equal numbers');
    expect(notes).toContain('kept on disk');
    // UI-27 (board NebSnapshot): stat tiles add up the tables' counts, and inserted rows are green lines.
    const stat = (id: string): string =>
      byTestId(`snapshotDiff.stat.${id}`)
        ?.querySelector('[data-slot="stat-tile-value"]')
        ?.textContent?.trim() ?? '';
    expect(stat('tables')).toBe('4');
    expect(Number(stat('inserted'))).toBeGreaterThan(0);
    expect(refunds.querySelector('[data-testid="snapshotDiff.inserted"] li')?.className).toContain(
      'bg-success-soft',
    );
    // Nothing to run, and no markup from the diff.
    expect(byTestId('snapshotDiff.tab')?.querySelectorAll('button')).toHaveLength(0);
  });

  it('says so when the core no longer keeps the diff', async () => {
    const mounted = await mount();
    await show(mounted, '0192f3a4-7b2c-4d4e-9f90-00000000dead');
    await waitFor('snapshotDiff.tab');
    await vi.waitFor(() => expect(byTestId('shared.errorBlock')?.textContent).toContain('no longer kept'));
  });

  it('asks for a connection to open the view in when none is open', async () => {
    const mounted = await mount(false);
    const toast = vi.spyOn(mounted.shell.toasts, 'show');
    await show(mounted, MOCK_DIFF_ID);
    expect(toast).toHaveBeenCalledWith({
      kind: 'error',
      title: 'Open a database connection to see these changes',
    });
    expect(document.querySelector('[data-testid="snapshotDiff.tab"]')).toBeNull();
  });
});
