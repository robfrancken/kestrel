import type { SshSession } from '@suite/ssh';
import { describe, expect, it } from 'vitest';

import { PROBE_HEADER } from '#core/servers/probe';
import { createMonitorRemote } from '../remote';
import { MONITOR_HEADER } from '../script';
import type { SourceCursor } from '../types';
import { access, frame, MARKER } from './framing';

// Monitor applet design §7 "MonitorRemote" (WP 16.3): the four reads over a session, each a framed script with a fresh
// marker, its output capped and within a deadline; TOOL_FAILED without the Server's stderr; nothing that prompts
// (MON-3).

/** A session that answers each script by its header and its last line, with the marker it sent. */
function serverSaying(answers: Record<string, string[]>, sent: string[] = []): SshSession {
  return {
    exec: (command) => {
      sent.push(command);
      const marker = /(?:K|MON_MARKER)=\W*([0-9a-f]{32})/.exec(command)?.[1] ?? '';
      const call = command.includes(PROBE_HEADER) ? 'probe' : (/(mon_\w+)\s*'?\s*$/.exec(command)?.[1] ?? '');
      const lines = answers[call] ?? [];
      return Promise.resolve({ stdout: lines.join('\n').replaceAll(MARKER, marker), stderr: '', code: 0 });
    },
    spawn: () => Promise.reject(new Error('no')),
    close: () => Promise.resolve(),
  };
}

const PROBE = [
  `\u001e${MARKER}\u001fos.id\u001fubuntu`,
  `\u001e${MARKER}\u001fos.version\u001f24.04`,
  `\u001e${MARKER}\u001fuid\u001f1000`,
  `\u001e${MARKER}\u001fhome\u001f/home/deploy`,
  `\u001e${MARKER}\u001fgroups\u001fdeploy sudo adm`,
  `\u001e${MARKER}\u001fsudo.exit\u001f0`,
];

describe('the remote reads', () => {
  it('reads access from the shared probe and the access script', async () => {
    const sent: string[] = [];
    const read = await createMonitorRemote().access(
      serverSaying(
        {
          probe: PROBE,
          mon_access: [
            frame('login', 'deploy'),
            frame('groups', 'deploy sudo adm'),
            frame('tool', 'journalctl'),
            frame('tool', 'apt-get'),
            frame('tool', 'supervisorctl'),
            frame('hardlinks', 1),
          ],
        },
        sent,
      ),
    );
    expect(read).toMatchObject({
      login: 'deploy',
      privilege: 'sudo',
      groups: { adm: true, systemdJournal: false },
      tools: { journalctl: true, docker: false, supervisorctl: true },
      family: 'apt',
      dnf5: false,
      protectedHardlinks: true,
    });
    expect(sent[1]).toContain(MONITOR_HEADER);
  });

  it('runs a cycle and lists a source with an unusual path as unusualPath, never in the script', async () => {
    const sent: string[] = [];
    const sources: SourceCursor[] = [
      {
        id: 'app',
        origin: 'file',
        kind: 'laravel',
        path: '/var/www/shop/current/storage/logs/laravel.log',
        root: false,
        envFile: '/var/www/shop/shared/.env',
        offset: 0,
        inode: null,
        safe: false,
      },
      {
        id: 'odd',
        origin: 'file',
        kind: 'generic',
        path: '/etc/app/../shadow',
        root: false,
        envFile: null,
        offset: 0,
        inode: null,
        safe: false,
      },
    ];
    const text = '[2026-11-14 10:00:00] production.ERROR: ****\n';
    const read = await createMonitorRemote().cycle({
      session: serverSaying(
        {
          mon_cycle: [
            frame('load', '0.52 0.48 0.40 2/311 12345'),
            frame('cores', 2),
            frame('date', '1794124800+0000'),
            frame('unit', 'nginx.service loaded active running A high performance web server'),
            frame('fstat', 'app', 42, 46),
            frame('chunk', 'app', 42, 0, 46, Buffer.from(text).toString('base64')),
          ],
        },
        sent,
      ),
      access: access('none'),
      sources,
      budgetBytes: 1024 * 1024,
    });
    expect(read.health.load).toEqual([0.52, 0.48, 0.4]);
    expect(read.services.units[0]).toMatchObject({ unit: 'nginx.service', state: 'running' });
    expect(read.files).toEqual([expect.objectContaining({ id: 'app', text, offset: 46, inode: '42' })]);
    expect(read.unavailable).toEqual([{ id: 'odd', reason: 'unusualPath' }]);
    expect(sent[0]).not.toContain('shadow');
  });

  it('fails with TOOL_FAILED, never the Server’s stderr', async () => {
    const failing: SshSession = {
      exec: () => Promise.resolve({ stdout: '', stderr: 'DB_PASSWORD=hunter2', code: 1 }),
      spawn: () => Promise.reject(new Error('no')),
      close: () => Promise.resolve(),
    };
    const error = await createMonitorRemote()
      .updates(failing, 'apt', access())
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'TOOL_FAILED' });
    expect(JSON.stringify(error)).not.toContain('hunter2');
  });

  it('never prompts: root is only ever `sudo -n`, and only in the reads that need it', async () => {
    const sent: string[] = [];
    const remote = createMonitorRemote();
    const session = serverSaying({ probe: PROBE }, sent);
    const read = await remote.access(session);
    await remote.cycle({ session, access: read, sources: [], budgetBytes: 1024 });
    await remote.updates(session, 'apt', read);
    await remote.discover(session, []);
    for (const command of sent) {
      // `sudo` as a command, outside comments and `command -v sudo`: always `sudo -n`.
      const code = command
        .split('\n')
        .filter((line) => !/^\s*#/.test(line))
        .join('\n');
      for (const found of code.matchAll(/(?<!-v )\bsudo\s+(\S+)/g)) expect(found[1], found[0]).toBe('-n');
    }
  });
});
