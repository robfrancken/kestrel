import { describe, expect, it } from 'vitest';

import { REBOOT_ARGV } from '#core/applets/deploy/changes/script';
import { serverChanges } from '#core/servers/changes';
import type { OriginPort } from '#core/services';
import { serverDraft, useDeployCore } from './core';

// Monitor applet design §4.9 (WP 16.18): deploy's engine plans, applies and follows a server's upkeep for the monitor
// applet through the server-changes seam, which deploy registers when its module loads.

const start = useDeployCore();
const origin = { windowId: 'w1' } as unknown as OriginPort;

describe('deploy’s server changes', () => {
  it('plans a reboot through the seam: the change set as a window shows it, and what it stops', async () => {
    const t = start();
    const { projectId, serverId } = await t.project();
    const { id: web2 } = await t.client.servers.create({
      draft: serverDraft({ name: 'web-2', host: 'web-2.example.com' }),
    });
    await t.client.projects.link({
      projectId,
      environmentKey: 'staging',
      applet: 'shared',
      kind: 'server',
      targetId: web2,
    });

    const { changeSet, detail } = await serverChanges(t.core.services).plan(
      serverId,
      { area: 'reboot' },
      origin,
    );

    expect(changeSet).toMatchObject({
      serverId,
      request: { area: 'reboot' },
      riskClass: 'provision',
      operations: [{ kind: 'command', argv: [...REBOOT_ARGV], sudo: true, why: 'other' }],
      warnings: ['rebootOneAtATime'],
    });
    expect(detail).toEqual({
      area: 'reboot',
      stops: ['nginx.service'],
      environments: [
        { projectId, environmentKey: 'dev' },
        { projectId, environmentKey: 'staging' },
      ],
      siblings: [{ serverId: web2, name: 'web-2' }],
      kernel: '6.8.0-50-generic',
    });
  });

  it('cancels a reboot only when one is scheduled, and follows only jobs the core knows', async () => {
    const t = start();
    const { serverId } = await t.project();
    const changes = serverChanges(t.core.services);

    await expect(changes.cancelReboot(serverId, origin)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'noRebootScheduled' },
    });
    await expect(changes.cancelReboot('srv_unknown', origin)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(() => changes.onJobEnd('job_unknown', () => undefined)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    await expect(changes.apply('cs_unknown', 'a'.repeat(64), origin)).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
  });
});
