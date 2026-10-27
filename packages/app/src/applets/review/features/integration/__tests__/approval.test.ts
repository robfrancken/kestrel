import type { ApprovalStatus } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useApprovalStore } from '../stores/approval';
import {
  byTestId,
  click,
  fixtureSha,
  mountIntegration,
  PROJECT_IDS,
  settle,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Review Phase 2 plan §3.8 (PR 12, REVIEW-15): `review.approvalFor { branch?, sha? }`, from deploy's plan row and the
// merge notification. A dialog with the gate's answer for the commit (review.approvals.forCommit): the state pill, the
// summary, the pull request with its base and head, the record and the approver, with links on the account's host
// only, and Test this pull request (review.testPullRequest). It reads only. In acme/shop: e1e2e3f merges #120
// (approved); #131's head has new commits since ana's approval; #128's head has only another App's check; 7e7e7e0 is
// inside #120; d0d1d2d was pushed directly.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const DIALOG = 'review.approval.dialog';

async function approvalFor(
  payload: { sha?: string; branch?: string; since?: string | null },
  envelope: { projectId?: string; environmentKey?: string } = { projectId: PROJECT_IDS.shop },
): Promise<HTMLElement> {
  await app!.shell.commands.execute('review.approvalFor', { ...envelope, payload });
  await waitFor(DIALOG);
  await until(() => byTestId('review.approval.loading') === null);
  return byTestId(DIALOG)!;
}

const text = (id: string): string => byTestId(id)?.textContent?.trim() ?? '';

describe('the approval view', () => {
  it('shows an approved merge with its pull request, record and approver', async () => {
    app = await mountIntegration();
    await approvalFor(
      { sha: fixtureSha('e1e2e3f') },
      { projectId: PROJECT_IDS.shop, environmentKey: 'production' },
    );
    expect(byTestId('review.approval.state')?.getAttribute('data-state')).toBe('approved');
    expect(text('review.approval.state')).toContain('Approved');
    expect(text('review.approval.summary')).toContain('approved by @ana');
    expect(text('review.approval.pull')).toContain('#120');
    expect(text('review.approval.pull')).toContain('Add order export');
    expect(text('review.approval.pull')).toContain('main');
    expect(text('review.approval.pull')).toContain('7e7e7e1');
    expect(text('review.approval.pull')).toContain('Merged');
    expect(text('review.approval.record')).toContain('QA');
    expect(text('review.approval.approver')).toContain('@ana');

    const open = vi.spyOn(app.shell.platform, 'openExternal').mockResolvedValue();
    await click('review.approval.open.pull');
    expect(open).toHaveBeenCalledWith('https://github.com/acme/shop/pull/120');
  });

  it('calls an approval stale after new commits, and a commit inside a pull request stale too', async () => {
    app = await mountIntegration();
    await approvalFor({ branch: 'fix/vat-rounding' });
    expect(byTestId('review.approval.state')?.getAttribute('data-state')).toBe('stale');
    expect(text('review.approval.summary')).toContain('new commits');
    await click('review.approval.close');
    await until(() => byTestId(DIALOG) === null);

    await approvalFor({ sha: fixtureSha('7e7e7e0') });
    expect(byTestId('review.approval.state')?.getAttribute('data-state')).toBe('stale');
  });

  it('shows a commit no pull request produced, with nothing to test', async () => {
    app = await mountIntegration();
    await approvalFor({ sha: fixtureSha('d0d1d2d') });
    expect(byTestId('review.approval.state')?.getAttribute('data-state')).toBe('none');
    expect(byTestId('review.approval.pull')).toBeNull();
    expect(byTestId('review.approval.test')).toBeNull();
  });

  it('opens a pending pull request’s panel from Test this pull request, and posts nothing', async () => {
    app = await mountIntegration();
    await approvalFor({ branch: 'feature/refunds' });
    expect(byTestId('review.approval.state')?.getAttribute('data-state')).toBe('pending');
    expect(byTestId('review.approval.record')).toBeNull();
    await click('review.approval.test');
    await until(() => byTestId(DIALOG) === null);
    await waitFor('review.session.header');
    expect(app.shell.workspace.activeApplet).toBe('review');
    expect(await waitFor('review.session.startCard')).not.toBeNull();

    // GitHub keeps what the mock posts, and the gate reads it: still nothing on #128's head.
    const again = await app.shell.core.client.review.approvals.forCommit({
      projectId: PROJECT_IDS.shop,
      branch: 'feature/refunds',
    });
    expect(again.state).toBe('pending');
    expect(again.record).toBeNull();
  });

  it('is unknown for a Project without a repository', async () => {
    app = await mountIntegration();
    await approvalFor({ sha: fixtureSha('e1e2e3f') }, { projectId: PROJECT_IDS.broken });
    expect(byTestId('review.approval.state')?.getAttribute('data-state')).toBe('unknown');
    expect(byTestId('review.approval.test')).toBeNull();
  });

  it('shows the core’s refusal for a branch that isn’t there', async () => {
    app = await mountIntegration();
    await approvalFor({ branch: 'no/such-branch' });
    expect(byTestId('review.approval.error')).not.toBeNull();
    expect(byTestId('review.approval.state')).toBeNull();
  });

  it('asks for a Project when the link carries none, and asks GitHub nothing', async () => {
    app = await mountIntegration({ project: false });
    await approvalFor({ sha: fixtureSha('e1e2e3f') }, {});
    expect(text('review.approval.noProject')).not.toBe('');
    expect(useApprovalStore().status).toBeNull();
  });

  it('shows changes requested, and links only to pages on the repository’s host', async () => {
    app = await mountIntegration();
    await approvalFor({ sha: fixtureSha('e1e2e3f') });
    const store = useApprovalStore();
    const shown = store.status!;
    const crafted: ApprovalStatus = {
      ...shown,
      state: 'changesRequested',
      summary: 'QA: changes requested on 7e7e7e1 (#120, base main)',
      record: {
        kind: 'checkRun',
        name: 'QA',
        conclusion: 'failure',
        sha: fixtureSha('7e7e7e1'),
        base: 'main',
        url: 'https://evil.example/acme/shop/runs/1',
        at: '2026-10-24T08:00:00Z',
      },
      approvedBy: {
        login: 'ana',
        at: '2026-10-24T08:00:00Z',
        url: 'http://github.com/acme/shop/pull/120#r1',
      },
      pull: { ...shown.pull!, url: 'https://github.com.evil.example/acme/shop/pull/120' },
    };
    store.status = crafted;
    await settle();
    expect(byTestId('review.approval.state')?.getAttribute('data-state')).toBe('changesRequested');
    expect(text('review.approval.state')).toContain('Changes requested');
    expect(text('review.approval.record')).toContain('Failure');
    expect(byTestId('review.approval.open.record')).toBeNull();
    expect(byTestId('review.approval.open.review')).toBeNull();
    expect(byTestId('review.approval.open.pull')).toBeNull();

    store.status = {
      ...crafted,
      record: { ...crafted.record!, url: 'https://github.com/acme/shop/runs/1' },
      approvedBy: { ...crafted.approvedBy!, url: 'https://GitHub.com/acme/shop/pull/120#r1' },
    };
    await settle();
    expect(byTestId('review.approval.open.record')).not.toBeNull();
    expect(byTestId('review.approval.open.review')).not.toBeNull();
  });

  it('describes itself for the link sheet', async () => {
    app = await mountIntegration();
    const command = app.shell.registry.commands.get('review.approvalFor');
    const t = (key: string, params?: Record<string, unknown>) =>
      app!.shell.featureContext.i18n.t(key, params);
    expect(command?.handoff?.describe?.({ sha: fixtureSha('e1e2e3f') }, t)).toContain('e1e2e3f');
    expect(command?.handoff?.describe?.({ branch: 'main' }, t)).toContain('main');
  });
});

// Review Phase 3 plan §3.4 (PR 12, REVIEW-23): with `since`, the commit live on the environment, the view lists every
// pull request merged after it with its state. "Approved by" names the newest pull request's approver only, so it shows
// only when the whole range is approved (security review of #356).
describe('the range since the live commit', () => {
  const LIVE = fixtureSha('c0c0c0c');

  it('lists each pull request with its state and a link on the account’s host, and no approver unless all are approved', async () => {
    app = await mountIntegration();
    await approvalFor(
      { sha: fixtureSha('f0f1f2f'), since: LIVE },
      { projectId: PROJECT_IDS.shop, environmentKey: 'production' },
    );
    expect(byTestId('review.approval.state')?.getAttribute('data-state')).toBe('pending');
    const range = byTestId('review.approval.range')!;
    expect(range.textContent).toContain('since c0c0c0c');
    expect(text('review.approval.range.pull.120')).toContain('#120');
    expect(
      byTestId('review.approval.range.pull.120')?.querySelector('[data-state]')?.getAttribute('data-state'),
    ).toBe('approved');
    expect(
      byTestId('review.approval.range.pull.128')?.querySelector('[data-state]')?.getAttribute('data-state'),
    ).not.toBe('approved');
    expect(byTestId('review.approval.approver')).toBeNull();
    const open = vi.spyOn(app.shell.platform, 'openExternal').mockResolvedValue();
    await click('review.approval.range.open.128');
    expect(open).toHaveBeenCalledWith('https://github.com/acme/shop/pull/128');
  });

  it('shows the approver when every pull request of the range is approved', async () => {
    app = await mountIntegration();
    await approvalFor({ sha: fixtureSha('e1e2e3f'), since: LIVE });
    expect(byTestId('review.approval.state')?.getAttribute('data-state')).toBe('approved');
    expect(byTestId('review.approval.range.pull.120')).not.toBeNull();
    expect(text('review.approval.approver')).toContain('@ana');
  });

  it('counts the commits that came from no pull request', async () => {
    app = await mountIntegration();
    await approvalFor({ sha: fixtureSha('d0d1d2d'), since: LIVE });
    expect(text('review.approval.range.unreviewed')).toContain('1 commit came from no pull request');
    expect(byTestId('review.approval.approver')).toBeNull();
  });

  it('says when it couldn’t trace back to the live commit, and when what is live isn’t known', async () => {
    app = await mountIntegration();
    await approvalFor({ sha: fixtureSha('e1e2e3f'), since: fixtureSha('abcabca') });
    expect(byTestId('review.approval.state')?.getAttribute('data-state')).toBe('unknown');
    expect(text('review.approval.range.reason')).toContain('Couldn’t trace back to the live commit abcabca');
    expect(byTestId('review.approval.approver')).toBeNull();
    await click('review.approval.close');
    await until(() => byTestId(DIALOG) === null);

    await approvalFor(
      { sha: fixtureSha('e1e2e3f'), since: null },
      { projectId: PROJECT_IDS.shop, environmentKey: 'production' },
    );
    expect(text('review.approval.range.reason')).toContain('Can’t tell what is live');
  });
});
