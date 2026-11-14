import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { monitorServerDir, sweepMonitorProjectDirs, sweepMonitorServerDirs } from '../index';

// Monitor applet design §4.12 (security review): a Server's folder goes with the Server, even when it was removed
// while no check ran. Only real folders named as the store names Servers, never through a link.

const KEPT = '0193a1b2-0000-7000-8000-000000000001';
const GONE = '0193a1b2-0000-7000-8000-000000000002';
const LINKED = '0193a1b2-0000-7000-8000-000000000003';

describe('the monitor folders', () => {
  let dataDir = '';
  let outside = '';
  beforeEach(() => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'suite-monitor-folders-'));
    outside = mkdtempSync(path.join(tmpdir(), 'suite-monitor-outside-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('removes the folder of a Server that is gone, and nothing else', () => {
    for (const id of [KEPT, GONE]) {
      mkdirSync(monitorServerDir(dataDir, id), { recursive: true });
      writeFileSync(path.join(monitorServerDir(dataDir, id), 'monitor.db'), '');
    }
    mkdirSync(path.join(dataDir, 'monitor', 'osv'));
    writeFileSync(path.join(dataDir, 'monitor', 'feeds.db'), '');
    writeFileSync(path.join(outside, 'precious'), '');
    if (process.platform !== 'win32') symlinkSync(outside, path.join(dataDir, 'monitor', LINKED));

    sweepMonitorServerDirs(dataDir, (serverId) => serverId === KEPT);

    expect(existsSync(monitorServerDir(dataDir, KEPT))).toBe(true);
    expect(existsSync(monitorServerDir(dataDir, GONE))).toBe(false);
    expect(existsSync(path.join(dataDir, 'monitor', 'osv'))).toBe(true);
    expect(existsSync(path.join(dataDir, 'monitor', 'feeds.db'))).toBe(true);
    expect(existsSync(path.join(outside, 'precious'))).toBe(true);
  });

  it('does nothing before the monitor folder exists', () => {
    expect(() => sweepMonitorServerDirs(dataDir, () => false)).not.toThrow();
    expect(() => sweepMonitorProjectDirs(dataDir, () => false)).not.toThrow();
  });

  it('removes the scans of a Project that is gone (security review of #834)', () => {
    const projects = path.join(dataDir, 'monitor-projects');
    for (const id of [KEPT, GONE]) {
      mkdirSync(path.join(projects, id), { recursive: true });
      writeFileSync(path.join(projects, id, 'scans.db'), '');
    }
    writeFileSync(path.join(outside, 'precious'), '');
    if (process.platform !== 'win32') symlinkSync(outside, path.join(projects, LINKED));

    sweepMonitorProjectDirs(dataDir, (projectId) => projectId === KEPT);

    expect(existsSync(path.join(projects, KEPT, 'scans.db'))).toBe(true);
    expect(existsSync(path.join(projects, GONE))).toBe(false);
    expect(existsSync(path.join(outside, 'precious'))).toBe(true);
  });
});
