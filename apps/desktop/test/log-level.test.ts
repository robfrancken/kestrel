import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { coreArgs, parseCoreArgs } from '../src/main/core-args';
import { createLogLevelFile, startLogLevel } from '../src/main/log-level';
import { createMainLogger } from '../src/main/logging';
import { followSetting } from '../src/main/setting-follower';
import { fakeSettingsClient } from './fake-core-client';

// privacy.logLevel (UI clarity follow-ups from #535): main follows the setting through its own core client and keeps
// it in <dataDir>/log-level; the next start reads it for main's logger and forks the core with it.

let dir = '';
beforeEach(() => (dir = mkdtempSync(path.join(tmpdir(), 'suite-log-level-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const warn = { warn: vi.fn() };

describe('the saved log level', () => {
  it('is info when nothing was saved, or the file holds something else', () => {
    const file = path.join(dir, 'log-level');
    expect(createLogLevelFile(file, warn).read()).toBe('info');
    writeFileSync(file, 'loud\n');
    expect(createLogLevelFile(file, warn).read()).toBe('info');
  });

  it('a change of privacy.logLevel is saved, and the next start reads it', async () => {
    const file = path.join(dir, 'log-level');
    const saved = createLogLevelFile(file, warn);
    saved.read();
    const core = fakeSettingsClient({ 'privacy.logLevel': 'warn' });
    const follower = followSetting({
      openCoreClient: () => core.client,
      key: 'privacy.logLevel',
      onValue: (level) => saved.save(level),
      log: warn,
    });
    follower.start();
    await core.answer();
    expect(readFileSync(file, 'utf8').trim()).toBe('warn');
    core.change({ 'privacy.logLevel': 'debug' });
    expect(createLogLevelFile(file, warn).read()).toBe('debug');
    follower.stop();
    expect(core.closed()).toBe(true);
  });

  it('SUITE_LOG_LEVEL=debug wins over the saved level', () => {
    const file = path.join(dir, 'log-level');
    writeFileSync(file, 'error\n');
    const saved = createLogLevelFile(file, warn);
    expect(startLogLevel(saved, {})).toBe('error');
    expect(startLogLevel(saved, { SUITE_LOG_LEVEL: 'debug' })).toBe('debug');
  });

  it('reaches the main logger and the core', () => {
    const file = path.join(dir, 'log-level');
    writeFileSync(file, 'error\n');
    const level = startLogLevel(createLogLevelFile(file, warn), {});
    const log = createMainLogger({ logsDir: dir, level });
    log.info('dropped');
    log.error('kept');
    expect(readFileSync(log.file, 'utf8')).not.toContain('dropped');
    expect(readFileSync(log.file, 'utf8')).toContain('kept');
    const argv = coreArgs({ dataDir: dir, logLevel: level, mainLogFile: log.file, appDirs: [] });
    expect(parseCoreArgs(argv, {}).logLevel).toBe('error');
  });
});
