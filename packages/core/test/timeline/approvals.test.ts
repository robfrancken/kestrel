import { brand } from '@suite/brand';
import {
  DEFAULT_SAFETY_LADDER,
  type ApprovalRequest,
  type PromptRequest,
  type PromptResponse,
  type SafetyLadder,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createProjectsService } from '#core/projects/service';
import { createPromptManager } from '#core/runtime/prompts';
import { createProtection } from '#core/runtime/protection';
import { createMemoryStore } from '#core/store/memory';
import { timelineApprovalRecorder } from '#core/timeline/approvals';
import { createTimelineService } from '#core/timeline/service';
import { recordingEvents, recordingLogger, savedGrants, windowA } from '../runtime/fakes';

// Approvals and blocks on protected Project environments go to the Project's timeline (suite principles §4.4, §6; F4
// task 11): approved, blocked and cancelled, with the rung and where it came from. Unprotected environments and bare
// tags (no Project) aren't recorded.

type ConfirmRequest = Extract<PromptRequest, { kind: 'confirm' }>;

function setup(
  answer: (request: ConfirmRequest) => PromptResponse = () => ({ kind: 'confirm', confirmed: true }),
) {
  const store = createMemoryStore();
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  events.toOrigin = (origin, event, payload) => {
    if (event !== 'prompt.request') return;
    const request = payload as ConfirmRequest;
    queueMicrotask(() => prompts.respond(origin, request.promptId, answer(request)));
  };
  const projects = createProjectsService({ store, events, logger, grants: savedGrants(store) });
  const timeline = createTimelineService({ store, events, logger });
  const protection = createProtection({ store, prompts, projects, logger });
  protection.setRecorder(timelineApprovalRecorder(timeline, logger));
  const project = store.projects.insert({
    rootPath: '/nowhere/shop',
    data: {
      name: 'shop',
      color: null,
      environments: [
        { key: 'local', name: 'Local', tag: 'local' },
        { key: 'live', name: 'Live', tag: 'production' },
      ],
      detected: {
        laravel: false,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
      },
      lastGoodFile: null,
    },
  });
  const request = (extra: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
    applet: 'code',
    riskClass: 'execute',
    target: 'prod-eu',
    context: { projectId: project.id, environmentKey: 'live' },
    summary: 'User::count()\nand more',
    link: `${brand.executableName}://shell/openTimeline?project=shop&env=live`,
    ...extra,
  });
  const entries = () => timeline.list(project.id, {}, null, 100).events;
  return { store, protection, request, entries, logger, project };
}

describe('timelineApprovalRecorder', () => {
  it('records an approved run on a protected environment', async () => {
    const t = setup();
    const { approvalId } = await t.protection.requireApproval(t.request(), windowA);
    expect(t.entries()).toEqual([
      expect.objectContaining({
        projectId: t.project.id,
        environmentKey: 'live',
        applet: 'code',
        kind: 'approval',
        outcome: 'approved',
        summary: 'User::count()',
        targetRef: approvalId,
        actor: { kind: 'user' },
        rung: 'confirm',
        rungSource: 'default',
        link: `${brand.executableName}://shell/openTimeline?project=shop&env=live`,
        data: { riskClass: 'execute', target: 'prod-eu', team: null },
      }),
    ]);
  });

  it('records a blocked one, with where the rung came from', async () => {
    const t = setup();
    const ladder = structuredClone(DEFAULT_SAFETY_LADDER) as SafetyLadder;
    ladder.production.execute = 'block';
    t.store.settings.set('safety.ladder', ladder);
    await expect(t.protection.requireApproval(t.request(), windowA)).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    expect(t.entries()).toEqual([
      expect.objectContaining({ outcome: 'blocked', rung: 'block', rungSource: 'personal' }),
    ]);
  });

  it('records a cancelled one', async () => {
    const t = setup(() => ({ kind: 'confirm', confirmed: false }));
    await expect(t.protection.requireApproval(t.request(), windowA)).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
    expect(t.entries()).toEqual([expect.objectContaining({ outcome: 'cancelled', rung: 'confirm' })]);
  });

  it('records nothing for an unprotected environment or a bare tag', async () => {
    const t = setup();
    await t.protection.requireApproval(
      t.request({ context: { projectId: t.project.id, environmentKey: 'local' } }),
      windowA,
    );
    await t.protection.requireApproval(
      t.request({ context: { tag: 'production', name: 'prod-eu' } }),
      windowA,
    );
    expect(t.entries()).toEqual([]);
  });

  it('keeps a long first line to 500 characters, and never fails the approval when recording does', async () => {
    const t = setup();
    await t.protection.requireApproval(t.request({ summary: 'x'.repeat(900) }), windowA);
    expect(t.entries()[0]?.summary).toHaveLength(500);
    // Over the timeline's 16 KB of data: the entry is refused, the approval stands, and the log says so.
    const approved = await t.protection.requireApproval(t.request({ target: 'x'.repeat(20_000) }), windowA);
    expect(approved.approvalId).toMatch(/^apr_/);
    expect(t.entries()).toHaveLength(1);
    expect(t.logger.lines.some((line) => line.includes('timeline'))).toBe(true);
  });
});
