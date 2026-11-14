import type { SshSession } from '@suite/ssh';
import { describe, expect, it } from 'vitest';

import { PROBE_HEADER } from '#core/servers/probe';
import { createMonitorRemote } from '../remote';
import { MONITOR_HEADER } from '../script';
import { access, frame, MARKER, source } from './framing';

// Monitor applet design §7 "MonitorRemote" (WP 16.3), as the service consumes it (../seams.ts): the four reads over a
// session, each a framed script with a fresh marker, its output capped and within a deadline; TOOL_FAILED without
// the Server's stderr; nothing that prompts (MON-3).

/** A session that answers each script by its last line, with the marker it sent. */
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
const SCAN = [
  frame('login', 'deploy'),
  frame('groups', 'deploy sudo adm'),
  frame('tool', 'journalctl'),
  frame('tool', 'apt-get'),
  frame('unit', 'nginx.service loaded active running A high performance web server'),
  frame('logf', '/var/log/nginx/shop.access.log', 1, 0),
];

describe('the remote reads', () => {
  it('reads access from the shared probe and a scan', async () => {
    const sent: string[] = [];
    const read = await createMonitorRemote().access(serverSaying({ probe: PROBE, mon_discover: SCAN }, sent));
    expect(read).toEqual({
      login: 'deploy',
      privilege: 'sudo',
      groups: { adm: true, systemdJournal: false },
      helper: null,
      gaps: [],
      appUser: false,
      family: 'apt',
      os: { id: 'ubuntu', version: '24.04', pretty: '' },
      tools: { journalctl: true, docker: false, supervisorctl: false, needrestart: false },
    });
    expect(sent[1]).toContain(MONITOR_HEADER);
  });

  it('discovers with a scan, then the safe-read check of what only root can read', async () => {
    const sent: string[] = [];
    const read = await createMonitorRemote().discover(
      serverSaying(
        {
          mon_discover: SCAN,
          mon_check: [
            frame('root', 1),
            frame('hardlinks', 1),
            frame('stat', '/var/log root syslog 775 1 4096 directory'),
            frame('stat', '/var/log/nginx root adm 755 1 4096 directory'),
            frame('stat', '/var/log/nginx/shop.access.log www-data adm 640 1 900 regular file'),
          ],
        },
        sent,
      ),
      [],
    );
    expect(read.sources.find((s) => s.id === '/var/log/nginx/shop.access.log')).toMatchObject({
      root: true,
      available: true,
    });
    expect(read.sources.find((s) => s.id === 'journal:nginx.service')).toMatchObject({ available: true });
    expect(read.knownUnits).toEqual(['nginx.service']);
    expect(sent[1]).toContain("'/var/log/nginx/shop.access.log'");
  });

  it('runs a cycle into health, services and chunks, and reports a source it refused', async () => {
    const sent: string[] = [];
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
      sources: [
        source('app', 'file', '/var/www/shop/current/storage/logs/laravel.log', { kind: 'laravel' }),
        source('odd', 'file', '/etc/app/../shadow'),
      ],
      budgetBytes: 1024 * 1024,
      pinned: [],
    });
    expect(read.health).toMatchObject({ load1: 0.52, procs: 311, serverTime: 1_794_124_800_000 });
    expect(read.services[0]).toMatchObject({ id: 'nginx.service', state: 'running' });
    expect(read.chunks).toEqual([
      { sourceId: 'app', text, cursor: { offset: 46, inode: '42' }, skippedBytes: 0, backfill: true },
    ]);
    expect(read.unavailable).toEqual([{ sourceId: 'odd', reason: 'unusualPath' }]);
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

  it('never prompts: root is only ever `sudo -n`', async () => {
    const sent: string[] = [];
    const remote = createMonitorRemote();
    const session = serverSaying(
      { probe: PROBE, mon_discover: SCAN, mon_updates: [frame('apt.status', 0)] },
      sent,
    );
    const read = await remote.access(session);
    await remote.cycle({
      session,
      access: read,
      sources: [source('j', 'journal', 'nginx.service')],
      budgetBytes: 1024,
      pinned: [],
    });
    await remote.updates(session, 'apt', read);
    await remote.discover(session, []);
    for (const command of sent) {
      // `sudo` as a command, outside comments, `command -v sudo` and `has sudo`: always `sudo -n`.
      const code = command
        .split('\n')
        .filter((line) => !/^\s*#/.test(line))
        .join('\n');
      for (const found of code.matchAll(/(?<!-v |has )\bsudo\s+(\S+)/g))
        expect(found[1], found[0]).toBe('-n');
    }
  });
});
